import { expect, test } from "@playwright/test";
import { stubSharedCards } from "./support/cards.js";

// Headless Chrome draws no infobars, so these cover the geometry probe and the clean case.
// The infobar heights themselves come from headed Chrome readings in tests/infobar-band.test.js.
test.beforeEach(async ({ page }) => stubSharedCards(page));

const isReport = (res) => res.request().method() === "POST" && res.url().endsWith("/api/report");
const infobarReasons = (body) => body.verdict.reasons.map((reason) => reason.id).filter((id) => id.startsWith("infobar_"));

test("the report carries the window and page sizes and no infobar finding", async ({ page }) => {
  const response = page.waitForResponse(isReport);
  await page.goto("/");
  const body = await (await response).json();

  const { samples, dropped } = body.client.surfaces.windowGeometry;
  expect(dropped).toBe(0);
  expect(samples.length).toBeGreaterThan(0);
  expect(samples[0]).toMatchObject({ t: expect.any(Number), innerWidth: expect.any(Number), innerHeight: expect.any(Number) });
  expect(infobarReasons(body)).toEqual([]);
});

test("a resize during the visit is recorded, and a new viewport size is not an infobar", async ({ page }) => {
  const first = page.waitForResponse(isReport);
  await page.goto("/");
  await first;

  await page.setViewportSize({ width: 900, height: 600 });
  const second = page.waitForResponse(isReport);
  await page.locator("#runBtn").click();
  const body = await (await second).json();

  const samples = body.client.surfaces.windowGeometry.samples;
  expect(samples.length).toBeGreaterThan(1);
  expect(samples.at(-1)).toMatchObject({ innerWidth: 900, innerHeight: 600 });
  expect(infobarReasons(body)).toEqual([]);
});

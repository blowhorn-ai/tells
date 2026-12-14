import { expect, test } from "@playwright/test";
import { stubSharedCards } from "./support/cards.js";

// A docked side panel cannot be opened in headless Chrome, so the width-gap shape
// itself is covered in tests/takeover-overlay.test.js. These cover the clean page,
// an injected overlay and a consumer extension widget in a real browser.
test.beforeEach(async ({ page }) => stubSharedCards(page));

const isReport = (res) => res.request().method() === "POST" && res.url().endsWith("/api/report");
const overlayReasons = (body) => body.verdict.reasons.filter((reason) => reason.id === "takeover_overlay");

test("a clean page scans with no overlay candidate and no side-chrome gap", async ({ page }) => {
  const response = page.waitForResponse(isReport);
  await page.goto("/");
  const body = await (await response).json();

  expect(body.client.surfaces.takeoverOverlay).toEqual({ scanned: true, candidates: [] });
  expect(body.client.surfaces.sideChrome).toBeNull();
  expect(overlayReasons(body)).toEqual([]);
});

test("an injected full-viewport overlay is scored, even after it is removed", async ({ page }) => {
  const first = page.waitForResponse(isReport);
  await page.goto("/");
  await first;

  await page.evaluate(() => {
    const host = document.createElement("div");
    host.id = "takeover-host";
    host.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:2147483647";
    host.innerHTML = '<img src="chrome-extension://abcdefghijklmnopabcdefghijklmnop/icon.png" alt="">Click to take control';
    document.body.append(host);
  });
  // Let the MutationObserver record the host, then take it down so the run button is clickable.
  await page.waitForTimeout(100);
  await page.evaluate(() => document.querySelector("#takeover-host").remove());

  const second = page.waitForResponse(isReport);
  await page.locator("#runBtn").click();
  const body = await (await second).json();

  expect(overlayReasons(body)).toHaveLength(1);
  expect(overlayReasons(body)[0]).toMatchObject({ points: 12, severity: "medium" });
  expect(JSON.stringify(body.client.surfaces.takeoverOverlay)).not.toContain("abcdefghijklmnop");
});

test("a consumer extension widget does not score", async ({ page }) => {
  const first = page.waitForResponse(isReport);
  await page.goto("/");
  await first;

  await page.evaluate(() => {
    const icon = document.createElement("div");
    icon.style.cssText = "position:fixed;right:8px;bottom:8px;width:24px;height:24px;z-index:2147483647;" +
      "background-image:url(chrome-extension://abcdefghijklmnopabcdefghijklmnop/icon.png)";
    document.body.append(icon);
  });
  await page.waitForTimeout(100);

  const second = page.waitForResponse(isReport);
  await page.locator("#runBtn").click();
  const body = await (await second).json();

  expect(body.client.surfaces.takeoverOverlay.candidates).toEqual([]);
  expect(overlayReasons(body)).toEqual([]);
});

test("a narrowed viewport with no side chrome stays a pass", async ({ page }) => {
  const first = page.waitForResponse(isReport);
  await page.goto("/");
  await first;

  await page.setViewportSize({ width: 900, height: 600 });
  const second = page.waitForResponse(isReport);
  await page.locator("#runBtn").click();
  const body = await (await second).json();

  expect(body.client.surfaces.sideChrome).toBeNull();
  expect(overlayReasons(body)).toEqual([]);
});

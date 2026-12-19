// Intent: sharing is a deliberate press, and the page then shows the private link and when it stops working.
// A link belongs to the result it was made from.
import { expect, test } from "@playwright/test";

test("a share is sent only when Share this report is pressed, then the link and its end date show", async ({ page }) => {
  const shares = [];
  await page.route("**/api/share", async (route) => {
    shares.push(route.request().postDataJSON());
    await route.fulfill({
      json: { ok: true, id: "AAAAAAAAAAAAAAAAAAAAAA", url: "http://127.0.0.1/s/AAAAAAAAAAAAAAAAAAAAAA", expires_at: "2027-01-17T12:00:00.000Z" }
    });
  });
  await page.goto("/");
  await expect(page.locator("#shareBtn")).toBeDisabled();
  await expect(page.locator("#runBtn")).toBeEnabled({ timeout: 30_000 });
  await expect(page.locator("#downloadBtn")).toBeEnabled({ timeout: 30_000 });
  expect(shares).toHaveLength(0);

  await expect(page.locator("#shareBtn")).toBeEnabled();
  await page.locator("#shareBtn").click();
  await expect(page.locator("#shareLink")).toHaveValue("http://127.0.0.1/s/AAAAAAAAAAAAAAAAAAAAAA");
  const endsAt = await page.evaluate(() => new Date("2027-01-17T12:00:00.000Z").toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));
  await expect(page.locator("#shareMessage")).toContainText(endsAt);
  expect(shares).toHaveLength(1);
  expect(shares[0].share).toBe(true);
  expect(shares[0].client.browser).toBeTruthy();

  await page.locator("#runBtn").click();
  await expect(page.locator("#shareOut")).toBeHidden({ timeout: 30_000 });
  await expect(page.locator("#shareLink")).toHaveValue("");
});

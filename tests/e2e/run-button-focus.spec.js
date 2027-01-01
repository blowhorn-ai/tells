// Intent: starting a run from the button disables it, which drops keyboard focus. When the run
// finishes the button gets its focus back so the user can run again, unless they moved elsewhere.
import { expect, test } from "@playwright/test";

test.use({ locale: "en-US", timezoneId: "UTC" });

async function pressRun(page) {
  await page.goto("/");
  await expect(page.locator("#runBtn")).toBeEnabled({ timeout: 30_000 });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/report", async (route) => {
    await held;
    await route.continue();
  });
  await page.locator("#runBtn").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#runBtn")).not.toBeFocused();
  return release;
}

test("a keyboard-started run returns focus to Run the inspection when it finishes", async ({ page }) => {
  const release = await pressRun(page);
  release();
  await expect(page.locator("#runBtn")).toBeEnabled({ timeout: 30_000 });
  await expect(page.locator("#runBtn")).toBeFocused();
});

test("a run leaves focus alone after the user tabs elsewhere", async ({ page }) => {
  const release = await pressRun(page);
  await page.keyboard.press("Tab");
  const movedTo = await page.evaluateHandle(() => document.activeElement);
  release();
  await expect(page.locator("#runBtn")).toBeEnabled({ timeout: 30_000 });
  expect(await movedTo.evaluate((element) => element !== document.body && element === document.activeElement)).toBe(true);
});

test("a run does not take focus after the user clicks elsewhere", async ({ page }) => {
  const release = await pressRun(page);
  await page.locator("h1").first().click();
  release();
  await expect(page.locator("#runBtn")).toBeEnabled({ timeout: 30_000 });
  await expect(page.locator("#runBtn")).not.toBeFocused();
});

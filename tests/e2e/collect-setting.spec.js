import { expect, test } from "@playwright/test";

for (const width of [320, 883, 1440]) {
  test(`the collection checkbox sits directly left of its label at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 748 });
    await page.goto("/");
    const { box, text } = await page.locator("#collectToggle").evaluate((input) => {
      const range = document.createRange();
      range.selectNodeContents(input.parentElement.lastChild);
      return { box: input.getBoundingClientRect().toJSON(), text: range.getClientRects()[0].toJSON() };
    });
    expect(box.width).toBeLessThanOrEqual(20);
    expect(text.left - box.right).toBeGreaterThanOrEqual(4);
    expect(text.left - box.right).toBeLessThanOrEqual(12);
    expect(Math.abs((box.top + box.bottom) / 2 - (text.top + text.bottom) / 2)).toBeLessThanOrEqual(3);
  });
}

test("opting out still sends the collection header when browser storage is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() { throw new DOMException("Storage access denied", "SecurityError"); }
    });
  });
  const isReport = (response) => response.request().method() === "POST" && response.url().endsWith("/api/report");
  const initial = page.waitForResponse(isReport);
  await page.goto("/");
  await initial;

  const run = page.locator("#runBtn");
  await expect(run).toBeEnabled();
  await page.locator("#collectToggle").uncheck();
  await expect(page.locator("#collectNote")).toContainText("Not kept.");

  const next = page.waitForResponse(isReport);
  await run.click();
  const response = await next;
  expect(response.request().headers()["x-tells-collect"]).toBe("off");
});

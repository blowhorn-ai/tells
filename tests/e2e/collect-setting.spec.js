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

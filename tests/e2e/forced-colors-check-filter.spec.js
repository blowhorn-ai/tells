import { expect, test } from "@playwright/test";

test.describe("selected check filter in forced colors (issue #282)", () => {
  test.use({ forcedColors: "active" });

  test("the selected filter is marked differently from the others", async ({ page }) => {
    await page.goto("/");

    const pass = page.locator('[data-status-filter="pass"]');
    await expect(pass).toBeEnabled({ timeout: 60_000 });
    await pass.click();
    await expect(pass).toHaveAttribute("aria-pressed", "true");

    const colors = await page.evaluate(() => {
      const pick = (status) => {
        const style = getComputedStyle(document.querySelector(`[data-status-filter="${status}"]`));
        return { background: style.backgroundColor, color: style.color };
      };
      return { selected: pick("pass"), other: pick("all") };
    });

    expect(colors.selected.background, "selected filter background").not.toBe(colors.other.background);
    expect(colors.selected.color, "selected filter text color").not.toBe(colors.other.color);
  });
});

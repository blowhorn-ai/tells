import { expect, test } from "@playwright/test";

test.describe("input focus in forced colors", () => {
  test.use({ forcedColors: "active" });

  test("keyboard-focused text and checkbox inputs have a visible outline", async ({ page }) => {
    await page.goto("/");

    const focusByTab = async (id, maxTabs = 100) => {
      for (let i = 0; i < maxTabs; i++) {
        await page.keyboard.press("Tab");
        if (await page.evaluate((target) => document.activeElement?.id === target, id)) return;
      }
      throw new Error(`Could not reach #${id} with keyboard navigation`);
    };

    for (const id of ["agentName", "collectToggle"]) {
      await focusByTab(id);
      const outline = await page.locator(`#${id}`).evaluate((el) => {
        const style = getComputedStyle(el);
        return { style: style.outlineStyle, width: style.outlineWidth, color: style.outlineColor };
      });
      expect(outline.style, `#${id} outline style`).toBe("solid");
      expect(outline.width, `#${id} outline width`).toBe("2px");
      expect(outline.color, `#${id} outline color`).not.toBe("rgba(0, 0, 0, 0)");
    }
  });
});

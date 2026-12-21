import { test, expect } from '@playwright/test';

test('home page Compare saved reports action links to /compare/', async ({ page }) => {
  await page.goto('/');
  const compareLink = page.locator('.actions a#compareLink');
  await expect(compareLink).toBeVisible();
  await expect(compareLink).toHaveText('Compare saved reports');
  await expect(compareLink).toHaveAttribute('href', '/compare/');
  await compareLink.click();
  await expect(page).toHaveURL(/\/compare\/$/);
});

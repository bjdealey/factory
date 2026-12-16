import { expect, test } from '@playwright/test';

// @smoke specs run after every release against the live URL (scripts/smoke-web.mjs), so keep
// them fast and free of side effects: they run against production.
test('home page loads @smoke', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('{{title}}');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

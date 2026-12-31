import { productName } from '@{{name}}/shared';
import { expect, test } from './factory/extension.ts';
import { address } from './site.ts';

test('shows the title on the site @smoke', async ({ page, sample }) => {
  await sample(address, 'plain');
  await page.goto(address);
  await expect(page.getByRole('complementary', { name: productName })).toBeVisible();
});

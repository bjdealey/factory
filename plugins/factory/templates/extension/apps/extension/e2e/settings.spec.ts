import { productName } from '@{{name}}/shared';
import { expect, test } from './factory/extension.ts';
import { address } from './site.ts';

test('takes the title off the site, and remembers it @smoke', async ({
  extension,
  page,
  sample,
}) => {
  await sample(address, 'plain');
  await page.goto(address);
  const title = page.getByRole('complementary', { name: productName });
  await expect(title).toBeVisible();

  const settings = await extension.open('settings.html');
  await settings.getByLabel('Show the title on the page').uncheck();
  await expect(settings.getByRole('status')).toHaveText('Saved.');
  await expect(title).toBeHidden();

  await settings.reload();
  await expect(settings.getByLabel('Show the title on the page')).not.toBeChecked();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'A sample page' })).toBeVisible();
  await expect(title).toBeHidden();
});

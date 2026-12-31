#!/usr/bin/env node
// @ts-check
// Renders a product for plugin-ci, as new-repo.mjs would: the common template, one platform's and
// Operate's. Usage: node scripts/render-product.mjs <web|mobile|extension> <folder>
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mobileSettings, PRODUCT_FILE } from '../plugins/factory/scripts/lib/product.mjs';
import {
  renderTemplates,
  templateValues,
  TEMPLATES_DIR,
} from '../plugins/factory/scripts/lib/templates.mjs';

const [platform, folder] = process.argv.slice(2);
if (!['web', 'mobile', 'extension'].includes(platform) || !folder) {
  console.error('Usage: node scripts/render-product.mjs <web|mobile|extension> <folder>');
  process.exit(2);
}
const product = { name: 'ci-check', owner: 'o', factoryRepo: 'o/factory' };
const mobile = mobileSettings('com.example.cicheck', ['ios', 'android']);
const values = templateValues({ ...product, mobile });
// An extension's Operate files come with its own release.
const parts = ['common', platform, ...(platform === 'extension' ? [] : ['operate'])];
renderTemplates(
  parts.map((name) => join(TEMPLATES_DIR, name)),
  folder,
  values,
);
/** The public half only: nothing needs the other one. */
const key = () =>
  generateKeyPairSync('rsa', { modulusLength: 2048 })
    .publicKey.export({ type: 'spki', format: 'der' })
    .toString('base64');
const settings = {
  ...product,
  platforms: [platform],
  ...(platform === 'mobile' && { mobile }),
  ...(platform === 'extension' && {
    extension: { key: key(), sites: ['https://www.example.com/*'], permissions: ['storage'] },
  }),
};
mkdirSync(join(folder, '.factory'), { recursive: true });
writeFileSync(join(folder, PRODUCT_FILE), `${JSON.stringify(settings, null, 2)}\n`);

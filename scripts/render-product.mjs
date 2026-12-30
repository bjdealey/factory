#!/usr/bin/env node
// @ts-check
// Renders a product for plugin-ci, as new-repo.mjs would: the common template, one platform's and
// Operate's. Usage: node scripts/render-product.mjs <web|mobile> <folder>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mobileSettings, PRODUCT_FILE } from '../plugins/factory/scripts/lib/product.mjs';
import {
  renderTemplates,
  templateValues,
  TEMPLATES_DIR,
} from '../plugins/factory/scripts/lib/templates.mjs';

const [platform, folder] = process.argv.slice(2);
if (!['web', 'mobile'].includes(platform) || !folder) {
  console.error('Usage: node scripts/render-product.mjs <web|mobile> <folder>');
  process.exit(2);
}
const product = {
  ...{ name: 'ci-check', owner: 'o', factoryRepo: 'o/factory' },
  mobile: mobileSettings('com.example.cicheck', ['ios', 'android']),
};
const values = templateValues(product);
const sources = ['common', platform, 'operate'].map((name) => join(TEMPLATES_DIR, name));
renderTemplates(sources, folder, values);
const settings = { ...product, platforms: [platform] };
if (platform !== 'mobile') Reflect.deleteProperty(settings, 'mobile');
writeFileSync(join(folder, PRODUCT_FILE), `${JSON.stringify(settings, null, 2)}\n`);

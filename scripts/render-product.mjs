#!/usr/bin/env node
// @ts-check
// Renders a product for plugin-ci, as new-repo.mjs would: the common template, one platform's and
// Operate's. Usage: node scripts/render-product.mjs <web|mobile> <folder>
import { join } from 'node:path';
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
const values = templateValues({
  name: 'ci-check',
  owner: 'o',
  factoryRepo: 'o/factory',
  mobile: { id: 'com.example.cicheck', stores: ['ios', 'android'] },
});
const sources = ['common', platform, 'operate'].map((name) => join(TEMPLATES_DIR, name));
renderTemplates(sources, folder, values);

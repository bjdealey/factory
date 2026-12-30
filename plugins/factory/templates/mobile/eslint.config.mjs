// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// In a repo that the factory was added to, the owner's code isn't checked: what .factory/product.json lists, where a
// path is a name and not a pattern, and whatever is outside the folders and files below.
const settings = new URL('.factory/product.json', import.meta.url);
/** @type {string[]} */
const existing =
  (existsSync(settings) && JSON.parse(readFileSync(settings, 'utf8')).existing) || [];
const checked = [
  ...['apps', 'packages', 'scripts', 'e2e', 'spec', 'docs', 'tasks'],
  ...['.github', '.claude', '.factory', '.railway'],
  ...['eslint.config.mjs', 'vitest.config.ts', 'playwright.config.ts'],
];
const owners = [
  ...(existing.length ? ['*', ...checked.map((name) => `!${name}`)] : []),
  ...existing.map(
    (path) => path.replace(/[\\?*[\]{}()!+@#]/g, '\\$&') + (path.endsWith('/') ? '**' : ''),
  ),
];

export default tseslint.config(
  {
    ignores: [
      ...owners,
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      'coverage/**',
      // Made by Expo from app.config.ts.
      'apps/mobile/android/**',
      'apps/mobile/ios/**',
      'apps/mobile/.expo/**',
      'apps/mobile/preview/**',
      '.factory/**',
      // Build's agents work in worktrees here, each a whole copy of the repo (CP6).
      '.claude/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
);

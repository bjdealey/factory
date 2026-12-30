// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Code from before the factory was added, which .factory/product.json lists. A path there is a name, not a pattern.
const settings = new URL('.factory/product.json', import.meta.url);
/** @type {string[]} */
const existing =
  (existsSync(settings) && JSON.parse(readFileSync(settings, 'utf8')).existing) || [];
const before = existing.map(
  (path) => path.replace(/[\\?*[\]{}()!+@#]/g, '\\$&') + (path.endsWith('/') ? '**' : ''),
);

export default tseslint.config(
  {
    ignores: [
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
      ...before,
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

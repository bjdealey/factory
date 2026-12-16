// @ts-check
import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    // Workflow scripts end in a top-level return, which ESLint can't parse;
    // tests/build/build-dry-run.test.mjs compiles and runs them instead.
    ignores: ['node_modules/**', 'plugins/factory/templates/**', 'plugins/factory/workflows/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
];

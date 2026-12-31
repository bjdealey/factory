import { defineConfig } from '@playwright/test';

// Every *.spec.ts in e2e/ is a flow, and none may be skipped by a setting here. e2e/factory/extension.ts starts
// the browser. Don't edit this: the release's evidence rests on it.
export default defineConfig({
  testDir: './e2e',
  // Not the repo's tsconfig: its "paths" could put another file in Playwright's place.
  tsconfig: './e2e/factory/imports.json',
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 30_000,
  workers: process.env.CI ? 2 : undefined,
  reporter: 'list',
});

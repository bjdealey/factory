import { defineConfig, devices } from '@playwright/test';

// End-to-end tests run against a deployed URL (staging or a preview) or a local server.
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';

// Chromium finds a proxy in the environment by itself, but Playwright's `request` doesn't, and a
// Claude cloud session reaches a deployed URL only through one.
const proxy = baseURL.startsWith('https:') ? process.env.HTTPS_PROXY : undefined;

export default defineConfig({
  testDir: './e2e',
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL,
    ...(proxy ? { proxy: { server: proxy } } : {}),
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

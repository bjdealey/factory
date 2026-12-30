import { defineConfig } from 'vitest/config';

// Shared code only: the app's tests run on jest-expo (apps/mobile/jest.config.mjs).
export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.{ts,tsx}'],
    passWithNoTests: true,
  },
});

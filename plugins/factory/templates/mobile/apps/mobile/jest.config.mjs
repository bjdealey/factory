// @ts-check
/** @type {import('jest').Config} */
export default {
  preset: 'jest-expo',
  // The shared code is a root too, so that a change there runs the app tests that use it. Its own
  // tests run on Vitest. Keep a setup file out of src/ (say, jest.setup.ts beside this file): then a
  // change to it runs every test.
  roots: ['<rootDir>/src', '<rootDir>/../../packages'],
  testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
};

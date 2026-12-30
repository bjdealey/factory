// @ts-check
import { join } from 'node:path';
import { getSentryExpoConfig } from '@sentry/react-native/metro.js';

const config = getSentryExpoConfig(import.meta.dirname);
// Expo watches the workspace's packages, and the app also imports sentry.config.json from the root.
config.watchFolders = [...(config.watchFolders ?? []), join(import.meta.dirname, '..', '..')];

export default config;

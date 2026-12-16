import * as Sentry from '@sentry/node';
import config from '../../../sentry.config.json' with { type: 'json' };
import type { Release } from '../../../scripts/release.ts';

/** Starts Sentry once sentry.config.json has a DSN. Returns whether it started. */
export function initSentry(release: Release): boolean {
  if (!config.dsn) return false;
  Sentry.init({ dsn: config.dsn, release: release.sha, environment: release.environment });
  return true;
}

export function reportError(error: unknown): void {
  Sentry.captureException(error);
}

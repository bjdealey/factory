import * as Sentry from '@sentry/react';
import config from '../../../sentry.config.json';

/** Starts Sentry once sentry.config.json has a DSN (it isn't secret, so it's committed). */
export function initSentry(): void {
  if (!config.dsn) return;
  Sentry.init({ dsn: config.dsn, release: __RELEASE__, environment: __ENVIRONMENT__ });
}

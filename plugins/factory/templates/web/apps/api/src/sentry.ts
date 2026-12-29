import * as Sentry from '@sentry/node';
import config from '../../../sentry.config.json' with { type: 'json' };
import type { Release } from '../../../scripts/release.ts';
import { TEST_ERROR } from './app.ts';

/**
 * Sentry adds the request to every event: its URL, headers, cookies and the caller's address.
 * Anyone can trigger the staging test error, so nothing of their request may go with it.
 */
export function withoutTestRequest(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  if (!event.exception?.values?.some((e) => e.value?.startsWith(TEST_ERROR))) return event;
  delete event.request;
  delete event.user;
  delete event.breadcrumbs;
  return event;
}

/** Starts Sentry once sentry.config.json has a DSN. Returns whether it started. */
export function initSentry(release: Release, options: Sentry.NodeOptions = {}): boolean {
  const dsn = options.dsn ?? config.dsn;
  if (!dsn) return false;
  Sentry.init({
    ...options,
    dsn,
    release: release.sha,
    environment: release.environment,
    beforeSend: withoutTestRequest,
  });
  return true;
}

export function reportError(error: unknown): void {
  const isTest = error instanceof Error && error.message.startsWith(TEST_ERROR);
  // A new trace, because the request's own carries text from the caller's headers.
  if (isTest) Sentry.startNewTrace(() => Sentry.captureException(error));
  else Sentry.captureException(error);
}

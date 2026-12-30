import * as Sentry from '@sentry/react-native';
import config from '../../../sentry.config.json';

/** Starts Sentry once sentry.config.json has a DSN (it isn't secret, so it's committed). */
export function initSentry({ dsn }: { dsn: string } = config): void {
  if (!dsn) return;
  // The release's name comes from the native app. A build that isn't for the stores says so, and
  // then its errors stay out of production's.
  const environment =
    process.env.EXPO_PUBLIC_ENVIRONMENT ?? (__DEV__ ? 'development' : 'production');
  Sentry.init({ dsn, environment });
}

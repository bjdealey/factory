import { beforeEach, expect, jest, test } from '@jest/globals';
import * as Sentry from '@sentry/react-native';
import { initSentry } from './sentry';

jest.mock('@sentry/react-native', () => ({ init: jest.fn() }));
beforeEach(() => {
  jest.clearAllMocks();
});

test('starts nothing without a DSN', () => {
  initSentry({ dsn: '' });
  expect(Sentry.init).not.toHaveBeenCalled();
});

test('starts Sentry with the DSN', () => {
  initSentry({ dsn: 'https://key@example.com/1' });
  expect(Sentry.init).toHaveBeenCalledWith(
    expect.objectContaining({ dsn: 'https://key@example.com/1' }),
  );
});

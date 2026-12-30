import { expect, jest, test } from '@jest/globals';
import * as Sentry from '@sentry/react-native';
import './app/_layout';
import { startReport } from './factory/report';

const DSN = 'https://key@example.com/1';
jest.mock('../../../sentry.config.json', () => ({ dsn: 'https://key@example.com/1' }));
jest.mock('@sentry/react-native', () => ({ init: jest.fn(), wrap: jest.fn((root) => root) }));
jest.mock('./factory/report', () => ({ startReport: jest.fn() }));
jest.mock('expo-router', () => ({ Stack: () => null }));

test('the root layout starts Sentry with the committed DSN, then the preview report', () => {
  const init = jest.mocked(Sentry.init);
  const report = jest.mocked(startReport);
  expect(init).toHaveBeenCalledWith(expect.objectContaining({ dsn: DSN }));
  expect(report).toHaveBeenCalledTimes(1);
  // The report wraps the error handler that Sentry set.
  expect(init.mock.invocationCallOrder[0]).toBeLessThan(report.mock.invocationCallOrder[0] ?? 0);
});

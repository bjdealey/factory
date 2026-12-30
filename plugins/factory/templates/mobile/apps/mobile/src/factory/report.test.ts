import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { errorType, startReport } from './report';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const before = ErrorUtils.getGlobalHandler();
const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);

beforeEach(() => {
  log.mockClear();
});
afterEach(() => {
  ErrorUtils.setGlobalHandler(before);
});

test('says which commit it was built from', () => {
  startReport(SHA);
  expect(log.mock.calls).toEqual([[`factory:app {"sha":"${SHA}"}`]]);
});

test('says nothing, and leaves errors alone, in a build that has no commit', () => {
  startReport('');
  expect(log).not.toHaveBeenCalled();
  expect(ErrorUtils.getGlobalHandler()).toBe(before);
});

test('logs only the type of an uncaught error, and passes the error on', () => {
  const next = jest.fn();
  ErrorUtils.setGlobalHandler(next);
  startReport(SHA);
  const error = new TypeError('ada@example.com has no card 4242');
  ErrorUtils.getGlobalHandler()(error, true);
  expect(log.mock.calls.at(-1)).toEqual(['factory:error {"type":"TypeError"}']);
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/ada@example|4242|report\.test/);
  expect(next).toHaveBeenCalledWith(error, true);
});

test('logs only the type of a rejection that nobody handled', () => {
  const enablePromiseRejectionTracker = jest.fn();
  Object.assign(globalThis, { HermesInternal: { enablePromiseRejectionTracker } });
  try {
    startReport(SHA);
    const options = enablePromiseRejectionTracker.mock.calls[0]?.[0] as {
      allRejections: boolean;
      onUnhandled: (id: number, error: unknown) => void;
    };
    expect(options.allRejections).toBe(true);
    options.onUnhandled(1, new RangeError('ada@example.com'));
    expect(log.mock.calls.at(-1)).toEqual(['factory:error {"type":"RangeError"}']);
  } finally {
    Object.assign(globalThis, { HermesInternal: undefined });
  }
});

test('never logs a name that could hold data', () => {
  const error = new Error('x');
  error.name = 'Failed for ada@example.com';
  expect(errorType(error)).toBe('Error');
  expect(errorType('a string with data')).toBe('string');
});

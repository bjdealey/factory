import { expect, test } from 'vitest';
import { defaults, parseSettings } from './stored.ts';

test('reads what this version saves', () => {
  expect(parseSettings({ showTitle: false })).toEqual({ showTitle: false });
});

test.each([undefined, null, 'x', {}, { showTitle: 'yes' }])(
  'takes the defaults when %j is stored',
  (stored) => {
    expect(parseSettings(stored)).toEqual(defaults);
  },
);

test('ignores what another version added', () => {
  expect(parseSettings({ showTitle: false, later: 1 })).toEqual({ showTitle: false });
});

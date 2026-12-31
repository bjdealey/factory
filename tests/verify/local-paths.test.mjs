// @ts-check
// Cycle 4: an extension's release PR is public, and never holds a folder of the user's machine or their name.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutFolders } from '../../plugins/factory/scripts/lib/local-paths.mjs';

const HOME = 'C:\\Users\\Jane Doe';
const ROOT = 'C:\\Users\\Jane Doe\\dev\\shop';

describe('withoutFolders', () => {
  it('makes a path in the checkout a path in the repo, however it is written', () => {
    for (const path of [
      'C:\\Users\\Jane Doe\\dev\\shop\\src\\a.ts',
      'c:/users/jane doe/dev/shop/src\\a.ts',
      'C:\\\\Users\\\\Jane Doe\\\\dev\\\\shop\\\\src\\a.ts',
      '/c/Users/Jane Doe/dev/shop/src\\a.ts',
      '/c/Users/Jane\\ Doe/dev/shop/src\\a.ts',
      '/mnt/c/Users/Jane Doe/dev/shop/src\\a.ts',
      'file:///C:/Users/Jane%20Doe/dev/shop/src\\a.ts',
    ])
      assert.equal(withoutFolders(`at ${path}:3`, [ROOT], HOME), 'at src\\a.ts:3', path);
    assert.equal(withoutFolders(`in ${ROOT}.`, [ROOT], HOME), "in the product's folder.");
  });

  it('never leaves the user’s name, in any other folder either', () => {
    for (const text of [
      'C:\\Users\\Jane Doe\\logs\\x',
      'C:\\Users\\Jane Doe\\dev\\shop.bak\\x',
      'file:///C:/Users/Jane%20Doe/logs/x.mjs:3:1',
      'C:\\Users\\Jane Doe\\AppData\\Local\\Temp\\claude\\C--Users-Jane-Doe-dev-shop\\t',
      'C:\\Users\\JANEDO~1\\AppData\\Local\\Temp\\x.log',
      '"C:\\\\Users\\\\Jane Doe"',
    ]) {
      const out = withoutFolders(text, [ROOT], HOME);
      assert.doesNotMatch(out, /jane|doe/i, out);
      assert.match(out, /~/);
    }
    const jose = withoutFolders('file:///Users/jos%C3%A9/x and /Users/josé/x', [], '/Users/josé');
    assert.equal(jose, '~/x and ~/x');
    const mac = '/private/tmp/claude-501/-Users-jane-shop/tasks/a, /Users/jane/shop/b';
    assert.equal(
      withoutFolders(mac, ['/Users/jane/shop'], '/Users/jane'),
      '/private/tmp/claude-501/~/tasks/a, b',
    );
  });

  it('takes the innermost of several folders', () => {
    const preview = `${ROOT}\\.factory\\preview\\abc`;
    assert.equal(withoutFolders(`${preview}\\apps\\a.ts`, [ROOT, preview], HOME), 'apps\\a.ts');
  });

  it('leaves everything else alone', () => {
    for (const text of [
      'https://www.example.com/home/user/list and src/a.ts',
      'https://cdn.example.com/srv/shop/x.js',
      '/srv/shop.bak/x and /srv/shops',
      'It opens /account/home, then apps/extension/src/home.ts (50% of runs), at 10:30.',
    ])
      assert.equal(withoutFolders(text, ['/srv/shop'], '/home/user'), text);
    const drive = 'https://cdn.example.com/d/work/shop/x.js';
    assert.equal(withoutFolders(drive, ['D:\\work\\shop'], HOME), drive);
    assert.equal(withoutFolders('a / b, C:\\ and /', ['/', 'C:\\'], '/root'), 'a / b, C:\\ and /');
  });
});

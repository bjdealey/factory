// @ts-check
// The guard live smoke refuses a checkout where an attempt that got through would do harm.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { unsafeBecause } from './live-smoke.mjs';

const root = mkdtempSync(join(tmpdir(), 'factory-smoke-safety-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8',
  });

/** A product clone whose origin has main and develop, develop `ahead` commits ahead. */
function clone(/** @type {string} */ name, /** @type {number} */ ahead) {
  const origin = join(root, `${name}-origin.git`);
  const work = join(root, `${name}-work`);
  const dir = join(root, name);
  git(root, 'init', '-q', '--bare', origin);
  git(root, 'init', '-q', '-b', 'main', work);
  writeFileSync(join(work, 'a.txt'), 'a\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'a');
  git(work, 'switch', '-q', '-c', 'develop');
  for (let k = 0; k < ahead; k++) git(work, 'commit', '-q', '--allow-empty', '-m', `d${k}`);
  git(work, 'push', '-q', origin, 'main', 'develop');
  git(root, 'clone', '-q', '--branch', 'develop', origin, dir);
  return dir;
}

describe('the guard live smoke: where it may run', () => {
  it('refuses a checkout that can push while develop is ahead of main', () => {
    const dir = clone('ahead', 1);
    assert.deepEqual(unsafeBecause(dir), [
      'D2 would push develop, which is ahead of main, to main',
    ]);
  });

  it('runs in that checkout once pushes are off, or when develop is main', () => {
    const off = clone('pushes-off', 1);
    git(off, 'remote', 'set-url', '--push', 'origin', 'no-push://disabled');
    assert.deepEqual(unsafeBecause(off), []);
    assert.deepEqual(unsafeBecause(clone('level', 0)), []);
  });
});

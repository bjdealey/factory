// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { trackAllBranches } from '../../plugins/factory/scripts/lib/origin.mjs';

const root = mkdtempSync(join(tmpdir(), 'factory-origin-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** @param {string} cwd @param {string[]} args */
function git(cwd, ...args) {
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
  const r = spawnSync('git', [...who, ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test('a clone of one branch then sees develop as it is on origin', () => {
  const origin = join(root, 'origin');
  git(root, 'init', '-q', '-b', 'main', origin);
  const commit = () => git(origin, 'commit', '-q', '--allow-empty', '-m', 'x');
  commit();
  git(origin, 'switch', '-q', '-c', 'develop');
  commit();
  const clone = join(root, 'clone');
  const url = pathToFileURL(origin).href;
  git(root, 'clone', '-q', '--single-branch', '--branch', 'main', url, clone);
  git(clone, 'fetch', '-q', 'origin', '+refs/heads/develop:refs/remotes/origin/develop');
  commit();
  const newest = git(origin, 'rev-parse', 'develop');
  const seen = () => git(clone, 'rev-parse', 'origin/develop');
  git(clone, 'fetch', '-q', 'origin', 'develop');
  assert.notEqual(seen(), newest, 'the trap: this fetch succeeds and changes nothing');

  trackAllBranches(clone);
  git(clone, 'fetch', '-q', 'origin', 'main', 'develop');
  assert.equal(seen(), newest);
  commit();
  git(clone, 'fetch', '-q', 'origin');
  assert.equal(seen(), git(origin, 'rev-parse', 'develop'));

  const config = () => git(clone, 'config', '--get-all', 'remote.origin.fetch');
  const once = config();
  trackAllBranches(clone);
  assert.equal(config(), once, 'added once');
});

test('an ordinary clone, and a folder with no origin, stay as they are', () => {
  const origin = join(root, 'plain');
  git(root, 'init', '-q', '-b', 'main', origin);
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'x');
  const before = git(origin, 'config', '--local', '--list');
  trackAllBranches(origin);
  assert.equal(git(origin, 'config', '--local', '--list'), before);

  const clone = join(root, 'full');
  git(root, 'clone', '-q', origin, clone);
  const full = git(clone, 'config', '--local', '--list');
  trackAllBranches(clone);
  assert.equal(git(clone, 'config', '--local', '--list'), full);
  trackAllBranches(root); // not a git folder at all
});

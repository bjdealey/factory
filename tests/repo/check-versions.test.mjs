// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../scripts/check-versions.mjs', import.meta.url));

test("a change to the plugin or its guard needs that part's version raised", () => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-versions-'));
  try {
    const write = (/** @type {string} */ path, /** @type {string} */ text) => {
      const file = join(dir, 'plugins/factory', path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    };
    const git = (/** @type {string[]} */ ...args) => {
      const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
      const r = spawnSync('git', [...who, ...args], { cwd: dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    const commit = () => {
      git('add', '-A');
      git('commit', '-q', '-m', 'x');
    };
    const check = () => {
      const r = spawnSync(process.execPath, [SCRIPT, 'base'], { cwd: dir, encoding: 'utf8' });
      assert.equal(r.stderr, '');
      return { code: r.status, out: r.stdout };
    };
    const plugin = (/** @type {string} */ version) =>
      write('.claude-plugin/plugin.json', JSON.stringify({ version }));
    git('init', '-q');
    plugin('0.9.0');
    write('guard/VERSION', '1.3.0\n');
    write('guard/guard.mjs', '1');
    commit();
    git('branch', 'base');
    assert.deepEqual(check(), { code: 0, out: 'the plugin: unchanged\nthe guard: unchanged\n' });

    // What happened in 0.11.1: the plugin's version went up, the guard's didn't.
    plugin('0.10.0');
    write('guard/guard.mjs', '2');
    commit();
    assert.equal(check().code, 1);
    assert.match(check().out, /the plugin: 0\.9\.0 -> 0\.10\.0\n::error file=.*guard\/VERSION::/);

    write('guard/VERSION', '1.3.1\n');
    commit();
    assert.equal(check().code, 0);

    plugin('0.8.0');
    commit();
    assert.match(check().out, /plugin\.json::.*Raise it \(and package\.json\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

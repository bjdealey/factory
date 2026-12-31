// @ts-check
// T10: the SessionStart hook. At most 6 lines, silent outside factory products, fast, offline.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { findFactoryDirFast, resolveFactoryDir } from '../../plugins/factory/scripts/lib/paths.mjs';
import { nextAction, sessionSummary } from '../../plugins/factory/scripts/lib/summary.mjs';
import { makeFactoryDir, removeFactoryDirs } from './ledger-helpers.mjs';

after(removeFactoryDirs);

const HOOK = fileURLToPath(
  new URL('../../plugins/factory/hooks/session-start.mjs', import.meta.url),
);
const LEDGERS = fileURLToPath(new URL('../fixtures/ledgers/', import.meta.url));
const STATES = ['fresh', 'gate1-pending', 'mid-build', 'gate2-pending', 'released', 'blocked'];

/** @param {string} state */
function fixture(state) {
  return JSON.parse(readFileSync(join(LEDGERS, `${state}.json`), 'utf8'));
}

/**
 * Runs the hook as Claude Code would, with CLAUDE_PROJECT_DIR set and no FACTORY_DIR.
 * @param {string} projectDir
 */
function runHook(projectDir) {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, CLAUDE_PROJECT_DIR: projectDir };
  delete env.FACTORY_DIR;
  const started = process.hrtime.bigint();
  const result = spawnSync(process.execPath, [HOOK], { encoding: 'utf8', env });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, ms };
}

/**
 * A project folder whose .factory/ledger.json is the given fixture.
 * @param {string} state
 */
function projectWith(state) {
  const project = makeFactoryDir();
  mkdirSync(join(project, '.factory'));
  copyFileSync(join(LEDGERS, `${state}.json`), join(project, '.factory', 'ledger.json'));
  return project;
}

describe('SessionStart hook', () => {
  for (const state of STATES) {
    test(`"${state}": at most 6 lines, exit 0, names the stage and one next step`, () => {
      const result = runHook(projectWith(state));
      assert.equal(result.code, 0);
      const lines = result.stdout.trimEnd().split('\n');
      assert.ok(lines.length >= 2 && lines.length <= 6, `${lines.length} lines:\n${result.stdout}`);
      assert.match(lines[0], new RegExp(`stage "${fixture(state).stage}"`));
      assert.equal(lines.filter((line) => line.startsWith('Next (')).length, 1);
    });
  }

  test('prints nothing in a folder without .factory', () => {
    const result = runHook(makeFactoryDir());
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '');
  });

  test('gives one line of advice when the ledger is missing or unreadable', () => {
    const project = makeFactoryDir();
    mkdirSync(join(project, '.factory'));
    assert.match(runHook(project).stdout, /no ledger yet.*\/factory:resume/);
    writeFileSync(join(project, '.factory', 'ledger.json'), '{ nope');
    const result = runHook(project);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /unreadable.*\/factory:resume/);
  });

  test('runs in under 300 ms', () => {
    const project = projectWith('mid-build');
    runHook(project); // warm the file cache
    const fastest = Math.min(...Array.from({ length: 5 }, () => runHook(project).ms));
    assert.ok(fastest < 300, `fastest of 5 runs took ${fastest.toFixed(0)} ms`);
  });

  test('in a worktree, reads the main checkout ledger without running git', () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'factory-wt-')));
    try {
      const main = join(root, 'main');
      const git = (/** @type {string[]} */ ...args) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
          cwd: root,
          stdio: 'ignore',
        });
      git('init', '-q', main);
      git('-C', main, 'commit', '-q', '--allow-empty', '-m', 'base');
      git('-C', main, 'worktree', 'add', '-q', join(root, 'wt'));
      mkdirSync(join(main, '.factory'));
      copyFileSync(join(LEDGERS, 'gate2-pending.json'), join(main, '.factory', 'ledger.json'));
      const worktree = join(root, 'wt');
      assert.equal(findFactoryDirFast(worktree, {}), resolveFactoryDir(worktree, {}));
      assert.match(runHook(worktree).stdout, /stage "gate2"/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('next action', () => {
  test("gates are yours, with the PR link; building and verifying are Claude's", () => {
    assert.deepEqual(
      Object.fromEntries(STATES.map((state) => [state, nextAction(fixture(state)).who])),
      {
        fresh: 'claude',
        'gate1-pending': 'you',
        'mid-build': 'claude',
        'gate2-pending': 'you',
        released: 'nobody',
        blocked: 'you',
      },
    );
    assert.equal(nextAction(fixture('gate1-pending')).url, 'https://github.com/octo/demo/pull/3');
    assert.equal(nextAction(fixture('gate2-pending')).url, 'https://github.com/octo/demo/pull/41');
    assert.equal(nextAction(fixture('mid-build')).command, '/factory:build');
    assert.equal(nextAction(fixture('blocked')).url, 'https://github.com/octo/demo/issues/7');
  });

  test("an app's texts speak of the preview and testers, a site's of staging and production", () => {
    /** @param {string} state @param {object} [change] */
    const text = (state, change) => nextAction({ ...fixture(state), ...change }).text;
    const app = { platforms: ['mobile'] };
    for (const [state, change, site, mobile] of /** @type {[string, object, RegExp, RegExp][]} */ ([
      ['mid-build', { stage: 'verify' }, /on staging/, /by its preview run/],
      ['gate2-pending', {}, /to ship to production\.$/, /to send it to testers\.$/],
      ['released', {}, /^Released v[\d.]+\. /, /^Released v[\d.]+ to testers\. /],
    ])) {
      assert.match(text(state, change), site);
      assert.match(text(state, { ...change, ...app }), mobile);
      assert.doesNotMatch(text(state, { ...change, ...app }), /staging|production/);
    }
    assert.match(sessionSummary({ ...fixture('gate2-pending'), ...app }).join('\n'), /to testers/);
  });

  test("an extension's texts speak of its preview and the zip", () => {
    const helper = { platforms: /** @type {any} */ (['extension']) };
    const seen = [
      nextAction({ ...fixture('mid-build'), stage: 'verify', ...helper }).text,
      nextAction({ ...fixture('gate2-pending'), ...helper }).text,
      nextAction({ ...fixture('released'), ...helper }).text,
      ...sessionSummary({ ...fixture('gate2-pending'), ...helper }),
      ...sessionSummary({ ...fixture('released'), ...helper }),
    ];
    assert.match(seen[0], /by building its preview here/);
    assert.match(seen[1], /to publish it as a zip on GitHub\.$/);
    assert.match(seen[2], /^Released v[\d.]+ as a zip on GitHub\. /);
    assert.doesNotMatch(seen.join('\n'), /staging|production|testers|\bstores?\b/);
  });

  test('the summary shows the block reason and issue counts', () => {
    const lines = sessionSummary(fixture('blocked'));
    assert.match(lines.join('\n'), /Blocked since 2026-12-16 \(issue #7\)\./);
    assert.equal(lines.filter((line) => /Railway token for staging/.test(line)).length, 1);
    assert.match(lines.join('\n'), /Issues: 1 done, 1 in progress, 1 ready, 1 blocked\./);
  });
});

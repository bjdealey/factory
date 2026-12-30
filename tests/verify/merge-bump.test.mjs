// @ts-check
// T36 follow-up: Verify merges the version bump itself (merge-bump.mjs), and only a version bump.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { bumpProblems, checksState } from '../../plugins/factory/scripts/merge-bump.mjs';

const CLI = fileURLToPath(new URL('../../plugins/factory/scripts/merge-bump.mjs', import.meta.url));
const STUB = fileURLToPath(new URL('./gh-bump-stub.mjs', import.meta.url));

const BUMP = {
  state: 'OPEN',
  isDraft: false,
  baseRefName: 'develop',
  headRefName: 'chore/version-0.1.0',
  headRefOid: 'abc123',
  files: [{ path: 'package.json' }, { path: 'CHANGELOG.md' }],
};
/** @param {string} bucket */
const check = (bucket, name = 'ci') => ({ name, bucket, link: `https://ci/${name}` });

describe('bumpProblems', () => {
  it('accepts exactly a version bump into develop', () => {
    assert.deepEqual(bumpProblems(BUMP, '0.1.0'), []);
  });

  it('names everything that makes a PR more than a version bump', () => {
    const problems = bumpProblems(
      {
        ...BUMP,
        baseRefName: 'main',
        headRefName: 'feat/9-x',
        isDraft: true,
        files: [
          { path: 'package.json' },
          { path: 'a.ts' },
          { path: 'b.ts' },
          { path: 'c.ts' },
          { path: 'd.ts' },
        ],
      },
      '0.1.0',
    );
    assert.deepEqual(problems, [
      'it targets main, not develop',
      'its branch is feat/9-x, not chore/version-0.1.0',
      "it's a draft",
      'it changes a.ts, b.ts, c.ts and 1 more, not only package.json and CHANGELOG.md',
    ]);
    assert.deepEqual(bumpProblems({ ...BUMP, files: [] }, '0.1.0'), ['it changes nothing']);
    assert.deepEqual(bumpProblems(BUMP, '0.2.0'), [
      'its branch is chore/version-0.1.0, not chore/version-0.2.0',
    ]);
  });
});

describe('checksState', () => {
  it('fails on a failed or cancelled check, waits while any is pending or none started', () => {
    assert.equal(checksState([check('pass'), check('fail', 'e2e')]).state, 'fail');
    assert.match(checksState([check('fail', 'e2e')]).detail, /e2e \(https:\/\/ci\/e2e\)/);
    assert.equal(checksState([check('cancel')]).state, 'fail');
    assert.equal(checksState([check('pass'), check('pending', 'e2e')]).state, 'pending');
    assert.equal(checksState([]).state, 'pending');
    assert.deepEqual(checksState([check('pass'), check('skipping', 'x')]), {
      state: 'pass',
      detail: '2 check(s) passed',
    });
  });
});

describe('merge-bump.mjs', () => {
  /** @type {string} */
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'factory-bump-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /**
   * @param {Record<string, any>} state the stub's state
   * @param {Record<string, any>} [release]
   * @param {string[]} [extra]
   */
  const run = (state, release = { version: '0.1.0', pr: 40, notes: [] }, extra = []) => {
    writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
    writeFileSync(join(dir, 'calls.log'), '');
    writeFileSync(join(dir, 'result.json'), JSON.stringify({ repo: 'o/r', release }));
    const out = spawnSync(
      process.execPath,
      [CLI, '--result', join(dir, 'result.json'), '--interval', '0.01', ...extra],
      { encoding: 'utf8', env: { ...process.env, FACTORY_GH_BIN: STUB, GH_STUB_DIR: dir } },
    );
    const calls = readFileSync(join(dir, 'calls.log'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return {
      status: out.status,
      json: JSON.parse(out.stdout || 'null'),
      calls,
      stderr: out.stderr,
    };
  };
  /** @param {any[][]} calls */
  const merges = (calls) => calls.filter((c) => c.includes('PUT'));

  it('waits for the checks, then squash-merges at the checked head with a chore subject', () => {
    const { status, json, calls } = run({
      pr: BUMP,
      checks: ['none', [check('pending')], [check('pass')]],
    });
    assert.equal(status, 0, JSON.stringify(json));
    assert.deepEqual(json, {
      ready: true,
      pr: 40,
      version: '0.1.0',
      detail: 'merged PR #40 into develop',
    });
    assert.deepEqual(merges(calls), [
      [
        ...['api', '-X', 'PUT', 'repos/o/r/pulls/40/merge', '--input', '-'],
        {
          merge_method: 'squash',
          sha: 'abc123',
          commit_title: 'chore: bump version to 0.1.0 (#40)',
        },
      ],
    ]);
    assert.ok(
      calls.some((c) =>
        c.join(' ').includes('DELETE repos/o/r/git/refs/heads/chore/version-0.1.0'),
      ),
    );
  });

  it('never merges a PR that is more than a version bump, before or after the checks', () => {
    const wide = run({
      pr: { ...BUMP, files: [...BUMP.files, { path: 'apps/api/src/app.ts' }] },
      checks: [[check('pass')]],
    });
    assert.equal(wide.status, 1);
    assert.match(wide.json.detail, /isn't only a version bump: it changes apps\/api\/src\/app\.ts/);
    assert.deepEqual(merges(wide.calls), []);

    const moved = run({
      pr: BUMP,
      prAfterChecks: { ...BUMP, headRefOid: 'def456', files: [{ path: '.github/x.yml' }] },
      checks: [[check('pass')]],
    });
    assert.equal(moved.status, 1);
    assert.match(moved.json.detail, /new commits while being checked/);
    assert.deepEqual(merges(moved.calls), []);
  });

  it('stops on a failed check, a refused merge, or checks still running at the timeout', () => {
    const red = run({ pr: BUMP, checks: [[check('pass'), check('fail', 'e2e')]] });
    assert.equal(red.status, 1);
    assert.match(red.json.detail, /^PR #40: its checks failed: e2e/);
    assert.deepEqual(merges(red.calls), []);

    const refused = run({
      pr: BUMP,
      checks: [[check('pass')]],
      mergeError: 'gh: Pull request is not mergeable (HTTP 405)',
    });
    assert.equal(refused.status, 1);
    assert.match(refused.json.detail, /^PR #40 didn't merge: .*not mergeable/);

    const slow = run({ pr: BUMP, checks: [[check('pending')]] }, undefined, ['--timeout', '0']);
    assert.equal(slow.status, 1);
    assert.match(slow.json.detail, /ci still running after 0 minutes/);
  });

  it('is ready when the PR already merged, or develop already carries the version', () => {
    const merged = run({ pr: { ...BUMP, state: 'MERGED' }, checks: [[]] });
    assert.equal(merged.status, 0);
    assert.match(merged.json.detail, /already merged/);
    assert.deepEqual(merges(merged.calls), []);

    const carried = run(
      { developVersion: '0.1.0', checks: [[]] },
      { version: '0.1.0', pr: 0, notes: [] },
    );
    assert.equal(carried.status, 0);
    assert.equal(carried.json.detail, 'develop already carries 0.1.0');

    const behind = run(
      { developVersion: '0.0.9', checks: [[]] },
      { version: '0.1.0', pr: 0, notes: [] },
    );
    assert.equal(behind.status, 1);
    assert.match(behind.json.detail, /develop carries 0\.0\.9, not 0\.1\.0/);
  });

  it('refuses a closed PR, and a result without a release', () => {
    const closed = run({ pr: { ...BUMP, state: 'CLOSED' }, checks: [[]] });
    assert.equal(closed.status, 1);
    assert.equal(closed.json.detail, 'PR #40 is closed');
    const none = run({ checks: [[]] }, /** @type {any} */ (null));
    assert.equal(none.status, 1);
    assert.match(none.json.detail, /no repo or release version/);
  });
});

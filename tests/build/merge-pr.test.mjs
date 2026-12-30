// @ts-check
// merge-pr.mjs merges into develop and nothing else (R2). The guard doesn't look inside scripts, so
// every refusal is tested here, with and without the cloud's REST translation.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cloud, recorded, removeClouds } from '../fixtures/gh-rest/cloud.mjs';

after(removeClouds);

const SCRIPT = join(
  fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url)),
  'merge-pr.mjs',
);
const SUBJECT = 'feat: due dates (#70)';
const old = recorded['/pulls/65'];
const sha = 'a'.repeat(40);
const repo = old.base.repo;
/** An open PR into develop that may merge. */
const open = {
  ...old,
  ...{ number: 70, state: 'open', merged: false, merged_at: null, draft: false, mergeable: true },
  merge_commit_sha: 'trial',
  base: { ref: 'develop', sha: 'b', repo },
  head: { ref: 'feat/7-due', sha, repo },
};
const merged = {
  ...open,
  state: 'closed',
  merged: true,
  mergeable: null,
  merge_commit_sha: 'done1',
};
const ci = {
  ...{ id: 1, name: 'ci', status: 'completed', conclusion: 'success' },
  ...{ details_url: 'https://ci/1', check_suite: { id: 1 }, app: { id: 1 } },
};
const runs = (/** @type {object[]} */ ...changes) => ({
  total_count: changes.length,
  check_runs: changes.map((c, id) => ({ ...ci, id, ...c })),
});
const CHECKS = `/commits/${sha}/check-runs`;
const STATUS = `/commits/${sha}/status`;
const PUT = 'PUT /pulls/70/merge';
const GOOD = {
  '/pulls/70': open,
  '/pulls/70@3': merged,
  [CHECKS]: runs({}),
  [STATUS]: { total_count: 0, state: 'pending', statuses: [] },
  '/actions/runs': { total_count: 0, workflow_runs: [] },
  '/pulls': [],
  'pr diff': '',
  [PUT]: { merged: true },
  '/git/ref/heads/feat/7-due': { object: { sha } },
  'DELETE /git/refs/heads/feat/7-due': null,
};
const failure = (/** @type {number} */ status, message = 'No') => ({ status, body: { message } });

/** @param {Record<string, unknown>} [answers] @param {string[]} [args] @param {string} [rest] */
function merge(
  answers = {},
  args = ['70', '--repo', 'octo/todo-app', '--subject', SUBJECT],
  rest = '1',
) {
  const gh = cloud({ ...GOOD, ...answers });
  const out = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...gh.env, FACTORY_GH_REST: rest, FACTORY_MERGE_POLL_MS: '1' },
  });
  return {
    status: out.status,
    json: JSON.parse(out.stdout || 'null'),
    writes: gh.writes(),
    stderr: out.stderr,
  };
}

describe('merge-pr.mjs merges', () => {
  test('a checked PR into develop, naming its commit, then deletes its branch', () => {
    for (const rest of ['1', '0']) {
      const { status, json, writes } = merge({}, undefined, rest);
      assert.equal(status, 0, JSON.stringify(json));
      assert.deepEqual(json, { ok: true, pr: 70, sha: 'done1', branchDeleted: true });
      assert.deepEqual(writes, [
        [PUT, { merge_method: 'squash', sha, commit_title: SUBJECT }],
        ['DELETE /git/refs/heads/feat/7-due'],
      ]);
    }
  });

  test('with skipped and neutral checks, and a passed status', () => {
    const { status, json } = merge({
      [CHECKS]: runs(
        {},
        { name: 'e2e', conclusion: 'skipped' },
        { name: 'x', conclusion: 'neutral' },
      ),
      [STATUS]: { total_count: 1, statuses: [{ context: 'deploy', state: 'success' }] },
    });
    assert.equal(status, 0, JSON.stringify(json));
  });

  test("and says so when the branch can't be deleted, or has more commits", () => {
    const denied = merge({ 'DELETE /git/refs/heads/feat/7-due': failure(403) });
    assert.equal(denied.status, 0);
    assert.equal(denied.json.branchDeleted, false);
    const more = merge({ '/git/ref/heads/feat/7-due': { object: { sha: 'newer' } } });
    assert.equal(more.json.branchDeleted, false);
    assert.equal(more.writes.length, 1);
    const shared = merge({ '/pulls': [{ ...open, id: 9, number: 71 }] });
    assert.equal(shared.json.branchDeleted, false);
    assert.equal(shared.writes.length, 1);
  });

  test('nothing twice: a PR already merged into develop is done', () => {
    const { status, json, writes } = merge({ '/pulls/70': merged });
    assert.equal(status, 0);
    assert.equal(json.sha, 'done1');
    assert.ok(!writes.some(([call]) => call === PUT));
  });

  test('once GitHub knows whether it can', () => {
    const { status } = merge({
      '/pulls/70': { ...open, mergeable: null },
      '/pulls/70@3': open,
      '/pulls/70@5': merged,
    });
    assert.equal(status, 0);
  });

  test('and trusts the PR over a lost answer', () => {
    const { status, json } = merge({ [PUT]: failure(502) });
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.sha, 'done1');
  });

  test('with no Railway address in the commit', () => {
    const subject = 'fix: https://app-staging-1a2b.up.railway.app/x';
    const { writes } = merge({}, ['70', '--repo', 'octo/todo-app', '--subject', subject]);
    assert.equal(writes[0][1].commit_title, 'fix: $STAGING_URL/x');
  });
});

describe('merge-pr.mjs refuses, changing nothing', () => {
  const fork = { ...open.head, repo: { ...repo, full_name: 'other/todo-app' } };
  /** @type {[string, Record<string, unknown>, RegExp][]} */
  const refused = [
    [
      'main',
      { '/pulls/70': { ...open, base: { ...open.base, ref: 'main' } } },
      /targets main.*Only the owner/,
    ],
    [
      'main while GitHub is still working it out',
      { '/pulls/70': { ...open, mergeable: null, base: { ...open.base, ref: 'main' } } },
      /targets main/,
    ],
    [
      'another branch',
      { '/pulls/70': { ...open, base: { ...open.base, ref: 'feat/a' } } },
      /targets feat\/a/,
    ],
    ['a fork', { '/pulls/70': { ...open, head: fork } }, /from a fork/],
    ['a deleted fork', { '/pulls/70': { ...open, head: { ...fork, repo: null } } }, /from a fork/],
    [
      'main as the source',
      { '/pulls/70': { ...open, head: { ...open.head, ref: 'main' } } },
      /branch is main/,
    ],
    ['a draft', { '/pulls/70': { ...open, draft: true } }, /a draft/],
    ['a closed PR', { '/pulls/70': { ...open, state: 'closed' } }, /is closed/],
    ['conflicts', { '/pulls/70': { ...open, mergeable: false } }, /conflicts/],
    [
      'a PR merged elsewhere',
      { '/pulls/70': { ...merged, base: { ...open.base, ref: 'main' } } },
      /merged into main, not develop/,
    ],
    ['no checks', { [CHECKS]: runs() }, /`ci` hasn't passed/],
    ['no ci', { [CHECKS]: runs({ name: 'lint' }) }, /`ci` hasn't passed/],
    ['a skipped ci', { [CHECKS]: runs({ conclusion: 'skipped' }) }, /`ci` hasn't passed/],
    [
      'a failed check',
      { [CHECKS]: runs({}, { name: 'e2e', conclusion: 'failure' }) },
      /failed: e2e/,
    ],
    [
      'a cancelled check',
      { [CHECKS]: runs({}, { name: 'e2e', conclusion: 'cancelled' }) },
      /failed: e2e/,
    ],
    [
      'an unheard-of result',
      { [CHECKS]: runs({}, { name: 'e2e', conclusion: 'odd' }) },
      /failed: e2e/,
    ],
    [
      'an unfinished check',
      { [CHECKS]: runs({}, { name: 'e2e', status: 'in_progress', conclusion: null }) },
      /haven't finished: e2e/,
    ],
    [
      'a failed check on the second page',
      {
        [CHECKS]: runs(...Array.from({ length: 120 }, (_, i) => ({ name: i ? `c${i}` : 'ci' })), {
          name: 'last',
          conclusion: 'failure',
        }),
      },
      /failed: last/,
    ],
    [
      'a pending status',
      { [STATUS]: { total_count: 1, statuses: [{ context: 'deploy', state: 'pending' }] } },
      /haven't finished: deploy/,
    ],
    [
      'a failed status',
      { [STATUS]: { total_count: 1, statuses: [{ context: 'deploy', state: 'error' }] } },
      /failed: deploy/,
    ],
    [
      "a change to the mobile preview's script",
      {
        'pr diff':
          'diff --git a/apps/mobile/scripts/preview-report.mjs b/apps/mobile/scripts/preview-report.mjs\n--- a/apps/mobile/scripts/preview-report.mjs\n+++ b/apps/mobile/scripts/preview-report.mjs\n@@ -1 +1 @@\n+x\n',
      },
      /constraint check found .*preview-report\.mjs/,
    ],
    [
      'a constraint-check finding',
      {
        'pr diff':
          'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n a\n+// @ts-ignore\n',
      },
      /constraint check found .*src\/a\.ts/,
    ],
    [
      'a failure that another PR on the same commit passed later',
      {
        [CHECKS]: runs({ conclusion: 'failure' }, { check_suite: { id: 2 } }),
        '/actions/runs': {
          total_count: 2,
          workflow_runs: [1, 2].map((id) => ({
            ...{ id, check_suite_id: id, workflow_id: 1, event: 'pull_request' },
            ...{ path: 'ci.yml', status: 'completed', conclusion: 'success' },
          })),
        },
      },
      /failed: ci/,
    ],
    [
      'a workflow run that has no checks yet',
      {
        '/actions/runs': {
          total_count: 1,
          workflow_runs: [
            { id: 5, check_suite_id: 5, workflow_id: 1, path: 'e2e.yml', status: 'pending' },
          ],
        },
      },
      /haven't finished: workflow e2e\.yml/,
    ],
    [
      'new commits',
      { '/pulls/70@2': { ...open, head: { ...open.head, sha: 'c' } } },
      /new commits/,
    ],
    [
      'a base changed meanwhile',
      { '/pulls/70@2': { ...open, base: { ...open.base, ref: 'main' } } },
      /targets main/,
    ],
  ];
  for (const [name, answers, reason] of refused) {
    test(name, () => {
      const { status, json, writes } = merge(answers);
      assert.equal(status, 1, JSON.stringify(json));
      assert.equal(json.ok, false);
      assert.match(json.reason, reason);
      assert.ok(!writes.some(([call]) => call === PUT));
    });
  }

  test('bad usage', () => {
    const at = ['--repo', 'octo/todo-app', '--subject', 'x'];
    for (const args of [
      at,
      ['70', '71', ...at],
      ['feat/x', ...at],
      ['70', '--repo', 'octo/todo-app'],
      ['70', '--subject', 'x'],
      ['70', ...at, '--base', 'main'],
      ['70', '--repo', 'octo/todo-app', '--subject', 'a\nb'],
    ]) {
      const { status, writes } = merge({}, args);
      assert.equal(status, 2, args.join(' '));
      assert.deepEqual(writes, []);
    }
  });
});

describe('merge-pr.mjs exits 4 when it does not know', () => {
  /** @type {[string, Record<string, unknown>][]} */
  const unreadable = [
    ['the PR', { '/pulls/70': failure(502) }],
    ['its checks', { [CHECKS]: failure(502) }],
    ['a page of its checks', { [CHECKS]: { total_count: 5, check_runs: [ci] } }],
    ['its statuses', { [STATUS]: failure(403) }],
    ['the PR again', { '/pulls/70@2': failure(502) }],
  ];
  for (const [name, answers] of unreadable) {
    test(`${name} can't be read`, () => {
      const { status, json, writes } = merge(answers);
      assert.equal(status, 4);
      assert.match(json.error, /^nothing was merged: /);
      assert.deepEqual(writes, []);
    });
  }

  test('GitHub refuses the merge', () => {
    const { status, json } = merge({
      '/pulls/70@3': open,
      [PUT]: failure(409, 'Head branch was modified. Review and try the merge again.'),
    });
    assert.equal(status, 4);
    assert.match(json.error, /^nothing was merged: .*Head branch was modified/);
    const proxy = 'This path is not permitted through this proxy.';
    const denied = merge({ '/pulls/70@3': open, [PUT]: failure(403, proxy) });
    assert.match(denied.json.error, /^nothing was merged: /);
  });

  test("the result can't be read: it doesn't claim either", () => {
    for (const answers of [
      { '/pulls/70@3': failure(502) },
      { '/pulls/70@3': open, [PUT]: failure(502) },
      { '/pulls/70@3': open },
    ]) {
      const { status, json } = merge(answers);
      assert.equal(status, 4);
      assert.match(json.error, /^the merge was asked for, but/);
      assert.doesNotMatch(json.error, /nothing was merged/);
    }
  });
});

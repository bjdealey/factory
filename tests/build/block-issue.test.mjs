// @ts-check
// T40: the blocked policy for one issue, through block-issue.mjs and a gh stub.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MARKER } from '../../plugins/factory/scripts/block-issue.mjs';

const BIN = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
const STUB = fileURLToPath(new URL('./gh-stub.mjs', import.meta.url));

/** @type {string} */
let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'factory-block-'));
  mkdirSync(join(dir, 'factory'));
  writeFileSync(
    join(dir, 'state.json'),
    JSON.stringify({
      issues: [
        {
          number: 7,
          title: 'Export',
          state: 'OPEN',
          labels: ['factory:task', 'factory:in-progress', 'risk:low'],
          body: '',
        },
      ],
      prs: [
        {
          number: 31,
          state: 'OPEN',
          isDraft: false,
          headRefName: 'feat/7-export',
          body: 'Closes #7',
        },
      ],
    }),
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const env = () => ({
  ...process.env,
  FACTORY_GH_BIN: STUB,
  GH_STUB_DIR: dir,
  FACTORY_DIR: join(dir, 'factory'),
  FACTORY_NOW: '2026-12-16T10:00:00Z',
});
/** @param {string} script @param {string[]} args */
const node = (script, args) =>
  spawnSync(process.execPath, [join(BIN, script), ...args], {
    encoding: 'utf8',
    env: env(),
    cwd: dir,
  });
const block = (/** @type {string[]} */ extra = []) =>
  node('block-issue.mjs', [
    '7',
    '--phase',
    'ci',
    '--pr',
    '31',
    '--reason',
    'CI was still red after 3 attempt(s): lint',
    '--action',
    'Fix the check, then label #7 factory:ready again.',
    ...extra,
  ]);
const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));

describe('block-issue.mjs', () => {
  it('labels the issue blocked, says why and what unblocks it, and drafts its PR', () => {
    const result = block();
    assert.equal(result.status, 0, result.stderr);
    const out = JSON.parse(result.stdout);
    assert.equal(out.ok, true);
    assert.deepEqual(out.done, [
      'labelled factory:blocked',
      'commented on the issue',
      'made PR #31 a draft',
    ]);
    const { issues, prs } = state();
    assert.deepEqual(issues[0].labels, ['factory:task', 'risk:low', 'factory:blocked']);
    const comment = issues[0].comments[0].body;
    assert.ok(comment.startsWith(MARKER));
    assert.match(
      comment,
      /\*\*Build stopped on this issue\*\* \(CI\): CI was still red after 3 attempt\(s\): lint/,
    );
    assert.match(comment, /\*\*To unblock:\*\* Fix the check, then label #7 factory:ready again\./);
    assert.equal(prs[0].isDraft, true);
    assert.match(prs[0].comments[0].body, /left this PR as a draft for you: CI was still red/);
    assert.match(out.warnings[0], /no ledger here/);
  });

  it("records the block even when the PR can't be made a draft", () => {
    // As in a cloud session whose route for it fails.
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...state(), refuse: 'pr ready' }));
    const result = block();
    assert.equal(result.status, 0, result.stderr);
    const out = JSON.parse(result.stdout);
    assert.equal(out.ok, true);
    assert.deepEqual(out.done, ['labelled factory:blocked', 'commented on the issue']);
    assert.match(out.warnings[0], /^PR #31 isn't a draft, so convert it on GitHub: .*refused/);
    const { issues, prs } = state();
    assert.ok(issues[0].labels.includes('factory:blocked'));
    assert.equal(issues[0].comments.length, 1);
    assert.equal(prs[0].comments, undefined);
  });

  it('posts no Railway URL, and still changes nothing the second time (CP7)', () => {
    const args = [
      '7',
      '--phase',
      'implement',
      '--reason',
      'GET https://app-staging-1a2b3c4d.up.railway.app/api/todos returns HTML',
      '--action',
      'Fix the routes, then label #7 factory:ready again.',
    ];
    const first = node('block-issue.mjs', args);
    assert.equal(first.status, 0, first.stderr);
    const log = readFileSync(join(dir, 'calls.log'), 'utf8');
    assert.doesNotMatch(log, /railway\.app/);
    const [comment] = state().issues[0].comments;
    assert.match(comment.body, /GET \$STAGING_URL\/api\/todos returns HTML/);
    const before = state();
    assert.equal(node('block-issue.mjs', args).status, 0);
    assert.deepEqual(state(), before);
  });

  it('changes nothing the second time', () => {
    block();
    const before = state();
    const again = block();
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(state(), before);
  });

  it('records the block in the ledger when there is one', () => {
    const init = node('ledger.mjs', [
      'init',
      '--product',
      'demo',
      '--repo',
      'o/r',
      '--platforms',
      'web',
    ]);
    assert.equal(init.status, 0, init.stderr);
    const result = block();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(JSON.parse(result.stdout).done.includes('recorded in the ledger'));
    const ledger = JSON.parse(readFileSync(join(dir, 'factory', 'ledger.json'), 'utf8'));
    assert.deepEqual(
      ledger.issues.map((/** @type {any} */ i) => [i.number, i.state, i.pr]),
      [[7, 'blocked', 31]],
    );
  });

  it('leaves a merged or closed PR alone', () => {
    const s = state();
    s.prs[0].state = 'CLOSED';
    writeFileSync(join(dir, 'state.json'), JSON.stringify(s));
    const out = JSON.parse(block().stdout);
    assert.match(out.warnings[0], /PR #31 is closed, so it was left as it is/);
  });

  it('refuses bad usage and reports GitHub failures', () => {
    assert.equal(
      node('block-issue.mjs', ['7', '--phase', 'ci', '--reason', 'x']).status,
      2,
      'no --action',
    );
    assert.equal(
      node('block-issue.mjs', ['7', '--phase', 'deploy', '--reason', 'x', '--action', 'y']).status,
      2,
    );
    const missing = node('block-issue.mjs', [
      '99',
      '--phase',
      'review',
      '--reason',
      'x',
      '--action',
      'y',
    ]);
    assert.equal(missing.status, 4);
    assert.equal(JSON.parse(missing.stdout).ok, false);
  });
});

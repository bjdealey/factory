// @ts-check
// The ledger through a feature's whole cycle on a released product (spec R4.2, R6): rebuilt from
// GitHub at each step, with and without the ledger from before.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { runComment } from '../../plugins/factory/scripts/lib/build-runs.mjs';
import { ApprovalError } from '../../plugins/factory/scripts/lib/cycle.mjs';
import { fetchGitHubState, rebuildLedger } from '../../plugins/factory/scripts/lib/rebuild.mjs';
import { nextAction, sessionSummary } from '../../plugins/factory/scripts/lib/summary.mjs';
import {
  NOW,
  initLedger,
  ledger,
  makeFactoryDir,
  readLedgerFile,
  removeFactoryDirs,
} from './ledger-helpers.mjs';

after(removeFactoryDirs);

const day = (/** @type {number} */ n) => `2026-12-${String(n).padStart(2, '0')}T12:00:00Z`;
/** @param {number} number @param {number} created @param {number | null} merged @param {object} [more] */
const pr = (number, created, merged = null, more = {}) => ({
  ...{ number, state: merged ? 'MERGED' : 'OPEN', isDraft: false, baseRefName: 'main' },
  ...{ createdAt: day(created), mergedAt: merged && day(merged), ...more },
});
/** @param {number} number @param {string} label or 'done' */
const issue = (number, label) => ({
  ...{ number, state: label === 'done' ? 'CLOSED' : 'OPEN', closedByPullRequestsReferences: [] },
  labels: [{ name: 'factory:task' }, ...(label === 'done' ? [] : [{ name: `factory:${label}` }])],
});
/** @param {string} tagName @param {number} on */
const release = (tagName, on) => ({
  tagName,
  isDraft: false,
  isLatest: true,
  publishedAt: day(on),
});
/** A Build run's comment on a spec PR. @param {string} id @param {number | null} used */
const run = (id, used) => ({
  ...{ id: 1, body: runComment({ id, issues: [22], limit: 40, used }), html_url: 'u' },
  ...{ author_association: 'OWNER', created_at: day(10), updated_at: day(10) },
});

/** The first cycle, released on the 5th. #9 was deferred then, and is still parked. */
const V1 = {
  specs: [pr(1, 1, 2)],
  releasePrs: [pr(8, 4, 5)],
  issues: [issue(2, 'done'), issue(9, 'planned')],
  releases: [release('v0.1.0', 6)],
};
/** The feature's spec PR, merged on the 9th, and its issues. */
const SPEC = pr(20, 8, 9);
/** @param {string} label @param {string} [other] */
const feature = (label, other = label) => [...V1.issues, issue(22, label), issue(23, other)];

/**
 * What a rebuild makes of GitHub.
 * @param {Record<string, any>} [github] what differs from V1
 * @param {any} [previous]
 */
function rebuild(github = {}, previous = null) {
  /** @type {Record<string, any>} */
  const g = { ...V1, comments: /** @type {Record<number, object[]>} */ ({}), ...github };
  /** @param {string[]} args */
  const gh = (args) => {
    const [a, b] = args;
    if (a === 'repo') return { nameWithOwner: 'octo/demo', name: 'demo' };
    if (a === 'pr') return args.includes('factory:spec') ? g.specs : g.releasePrs;
    if (a === 'issue') return g.issues;
    if (a === 'release') return g.releases;
    return g.comments[Number(/issues\/(\d+)\/comments/.exec(b)?.[1])] ?? [];
  };
  const approvalOf = () => {
    if (g.approval instanceof Error) throw g.approval;
    return g.approval === undefined ? { issues: [22, 23] } : g.approval;
  };
  const rebuilt = rebuildLedger(fetchGitHubState(gh, approvalOf), previous, {
    ...{ platforms: ['web'], now: NOW },
  });
  const { who, command } = nextAction(rebuilt);
  const gates = [rebuilt.gates.gate1, rebuilt.gates.gate2].map((g) => g && [g.pr, g.state]);
  return { ...rebuilt, stage: rebuilt.stage, at: [rebuilt.stage, ...gates], who, command };
}

describe("a feature's cycle, rebuilt from GitHub", () => {
  const released = ['released', [1, 'passed'], [8, 'passed']];
  const specs = [...V1.specs, SPEC];
  /** @type {[string, Record<string, any>, any[], string, string | null][]} */
  const steps = [
    ['nothing in progress', {}, released, 'nobody', null],
    [
      'a draft spec PR',
      { specs: [...V1.specs, pr(20, 8, null, { isDraft: true })], issues: feature('planned') },
      ['gate1', undefined, undefined],
      'claude',
      '/factory:start --continue',
    ],
    [
      'the spec PR ready for review',
      { specs: [...V1.specs, pr(20, 8)], issues: feature('planned') },
      ['gate1', [20, 'pending'], undefined],
      'you',
      null,
    ],
    [
      'it merged, and its issues are still planned',
      { specs, issues: feature('planned') },
      ['gate1', [20, 'passed'], undefined],
      'claude',
      '/factory:start --wait',
    ],
    [
      'only some of them ready, as the follow-up was cut off',
      { specs, issues: feature('ready', 'planned') },
      ['gate1', [20, 'passed'], undefined],
      'claude',
      '/factory:start --wait',
    ],
    [
      'building',
      { specs, issues: feature('done', 'ready') },
      ['build', [20, 'passed'], undefined],
      'claude',
      '/factory:build',
    ],
    [
      'all built',
      { specs, issues: feature('done') },
      ['verify', [20, 'passed'], undefined],
      'claude',
      '/factory:verify',
    ],
    [
      'the release PR open',
      { specs, issues: feature('done'), releasePrs: [...V1.releasePrs, pr(30, 12)] },
      ['gate2', [20, 'passed'], [30, 'pending']],
      'you',
      null,
    ],
    [
      'it merged, and no release since',
      { specs, issues: feature('done'), releasePrs: [...V1.releasePrs, pr(30, 12, 13)] },
      ['gate2', [20, 'passed'], [30, 'passed']],
      'claude',
      '/factory:verify',
    ],
    [
      'released',
      {
        ...{ specs, issues: feature('done'), releasePrs: [...V1.releasePrs, pr(30, 12, 13)] },
        releases: [release('v0.2.0', 14), ...V1.releases],
      },
      ['released', [20, 'passed'], [30, 'passed']],
      'nobody',
      null,
    ],
  ];
  for (const [name, github, at, who, command] of steps) {
    test(name, () => {
      const lost = rebuild(github);
      assert.deepEqual([lost.at, lost.who, lost.command], [at, who, command]);
      // The old ledger, from before the feature, changes nothing.
      const kept = rebuild(github, rebuildLedgerOf());
      assert.deepEqual([kept.at, kept.who, kept.command], [at, who, command]);
    });
  }
  /** The product's ledger as it was once v0.1.0 was out, less what rebuild() adds. */
  const rebuildLedgerOf = () => {
    const before = /** @type {Record<string, any>} */ (rebuild());
    for (const added of ['at', 'who', 'command']) delete before[added];
    return before;
  };

  test('closing the spec PR makes the product released again, and reopening it brings it back', () => {
    const closed = { ...pr(20, 8), state: 'CLOSED' };
    const issues = feature('planned');
    assert.deepEqual(rebuild({ specs: [...V1.specs, closed], issues }).at, released);
    const reopened = rebuild({ specs: [...V1.specs, pr(20, 8)], issues });
    assert.deepEqual(reopened.at, ['gate1', [20, 'pending'], undefined]);
  });

  test("a hotfix's release leaves the stage alone", () => {
    const releases = [release('v0.1.1', 11), ...V1.releases];
    const building = { specs, issues: feature('ready') };
    assert.equal(rebuild({ ...building, releases }).stage, 'build');
    // Merged on the 13th: a release from before that isn't it.
    const releasePrs = [...V1.releasePrs, pr(30, 12, 13)];
    assert.equal(rebuild({ specs, issues: feature('done'), releasePrs, releases }).stage, 'gate2');
  });

  test('parked issues are not the feature’s, and one set aside while building stays so', () => {
    // #9 is planned in every step above. #23 went back to planned after Build had started.
    const comments = { 20: [run('build-2', 9)] };
    const github = { specs, issues: feature('ready', 'planned'), comments };
    assert.equal(rebuild(github).stage, 'build');
  });

  test('without an approval, Gate 1’s follow-up is due while every issue is planned', () => {
    const github = { specs: [pr(1, 1, 2)], releasePrs: [], releases: [], approval: null };
    const planned = [issue(2, 'planned'), issue(3, 'planned')];
    assert.equal(rebuild({ ...github, issues: planned }).stage, 'gate1');
    assert.equal(rebuild({ ...github, issues: [issue(2, 'ready'), planned[1]] }).stage, 'build');
    assert.equal(rebuild({ ...github, issues: [issue(2, 'done'), planned[1]] }).stage, 'verify');
    // One that can't be used is for the follow-up to report.
    const approval = new ApprovalError('it lists an issue twice');
    assert.equal(
      rebuild({ ...github, issues: [issue(2, 'done'), planned[1]], approval }).stage,
      'gate1',
    );
  });

  test('a spec PR merged without its approval stays at Gate 1, for the follow-up to report', () => {
    // Before its issues were made, also with a blocked one left from before.
    const approval = new ApprovalError('it adds no approval file');
    for (const issues of [V1.issues.slice(0, 1), [issue(2, 'done'), issue(7, 'ready')]])
      assert.equal(rebuild({ specs, issues, approval }).stage, 'gate1');
    // A product and spec PR from before 0.11.0, whose first issues are done.
    const issues = [issue(2, 'done'), issue(22, 'planned')];
    assert.equal(rebuild({ specs, issues, approval: null }).stage, 'gate1');
    // One closed since it merged was built: what's planned is parked.
    const built = [{ ...issue(21, 'done'), closedAt: day(11) }, ...V1.issues];
    assert.equal(rebuild({ specs, issues: built, approval: null }).stage, 'verify');
  });

  test('a block from before the release ends with it', () => {
    const blocked = { reason: 'x', issue: null, since: day(4), resumeStage: 'verify' };
    const previous = { ...rebuildLedgerOf(), stage: 'blocked', blocked };
    assert.equal(rebuild({}, previous).stage, 'released');
  });

  test('a PR merged into develop passes no gate', () => {
    const issues = feature('ready');
    const develop = { baseRefName: 'develop' };
    assert.deepEqual(rebuild({ specs: [...V1.specs, pr(20, 8, 9, develop)], issues }).at, released);
    const releasePrs = [...V1.releasePrs, pr(30, 12, 13, develop)];
    assert.equal(rebuild({ specs, issues, releasePrs }).stage, 'build');
  });

  test('only a version release puts a feature out', () => {
    const merged = {
      specs,
      issues: feature('done'),
      releasePrs: [...V1.releasePrs, pr(30, 12, 13)],
    };
    for (const tag of ['mobile-12', 'v0.2.0-rc.1'])
      assert.equal(rebuild({ ...merged, releases: [release(tag, 14)] }).stage, 'gate2', tag);
  });

  test('a block on a failed release ends once a release is published', () => {
    const merged = {
      specs,
      issues: feature('done'),
      releasePrs: [...V1.releasePrs, pr(30, 12, 13)],
    };
    const block = { reason: 'release v0.2.0 failed', issue: null, since: day(14) };
    const previous = {
      ...rebuildLedgerOf(),
      ...{ stage: 'blocked', blocked: { ...block, resumeStage: 'gate2' } },
    };
    const still = rebuild(merged, previous);
    assert.deepEqual([still.stage, still.blocked?.resumeStage], ['blocked', 'gate2']);
    const releases = [release('v0.2.1', 15), ...V1.releases];
    const over = rebuild({ ...merged, releases }, previous);
    assert.deepEqual([over.stage, over.blocked], ['released', null]);
    // Another block isn't about the release.
    const other = { ...previous, blocked: { ...block, resumeStage: 'operate' } };
    assert.equal(rebuild({ ...merged, releases }, other).stage, 'blocked');
  });

  test('keeps the runs of every cycle, so that none reuses an id', () => {
    const comments = { 1: [run('build-1', 84)], 20: [run('build-2', null)] };
    const { runs } = rebuild({ specs, issues: feature('ready'), comments });
    assert.deepEqual(
      runs?.map((r) => [r.id, r.agentCalls, r.status]),
      [
        ['build-1', 84, 'ok'],
        ['build-2', 0, 'running'],
      ],
    );
  });
});

describe('ledger new-cycle', () => {
  test('reopens both gates on a released product, and keeps the rest', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    ledger(dir, ['issue', '2', 'done']);
    ledger(dir, ['gate', 'gate1', 'passed', '--pr', '1']);
    ledger(dir, ['gate', 'gate2', 'passed', '--pr', '8']);
    ledger(dir, ['release', 'v0.1.0']);
    ledger(dir, ['run-start', 'triage']);
    const before = readLedgerFile(dir);
    assert.equal(before.stage, 'operate');
    assert.match(
      sessionSummary(before).join('\n'),
      /To add a feature, run \/factory:start "<feature>"/,
    );
    const result = ledger(dir, ['new-cycle']);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(readLedgerFile(dir), { ...before, stage: 'gate1', gates: {} });
    assert.equal(ledger(dir, ['validate']).code, 0);
    // While the release PR waits, a hotfix's release isn't Gate 2.
    const waiting = makeFactoryDir();
    initLedger(waiting);
    ledger(waiting, ['gate', 'gate2', 'pending', '--pr', '8']);
    ledger(waiting, ['release', 'v0.1.1']);
    assert.equal(readLedgerFile(waiting).stage, 'gate2');
    // A hotfix's release and a support run, while the feature is on its way.
    ledger(dir, ['release', 'v0.1.1']);
    ledger(dir, ['run-start', 'triage']);
    const after = readLedgerFile(dir);
    assert.deepEqual([after.stage, after.release.tag, after.gates], ['gate1', 'v0.1.1', {}]);
  });

  test('changes nothing at any other stage, and says what is in progress', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const refused = (/** @type {RegExp} */ why) => {
      const before = readLedgerFile(dir);
      const result = ledger(dir, ['new-cycle']);
      assert.equal(result.code, 1);
      assert.match(result.stderr, why);
      assert.deepEqual(readLedgerFile(dir), before);
    };
    refused(/stage "define", .*What's in progress: Finish Define/);
    ledger(dir, ['gate', 'gate1', 'pending', '--pr', '3']);
    refused(/Gate 1: review the spec PR #3/);
    ledger(dir, ['gate', 'gate1', 'passed', '--pr', '3']);
    refused(/stage "build"/);
    ledger(dir, ['gate', 'gate2', 'passed', '--pr', '41']);
    refused(/The release PR #41 merged\. Watch its release/);
    ledger(dir, ['block', 'the release failed']);
    refused(/Blocked: the release failed/);
  });
});

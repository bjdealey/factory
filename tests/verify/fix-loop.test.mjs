// @ts-check
// T43: Verify's fix loop (SPEC-verify, Phase B): the decision after each run, the issues it
// files, and whole scenarios through verify.js with stub agents.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  currentLoop,
  decide,
  findingIssue,
  MAX_LOOPS,
} from '../../plugins/factory/scripts/lib/fix-loop.mjs';
import { parseTaskIssue, taskKey } from '../../plugins/factory/scripts/lib/task-issue.mjs';
import { finding, runVerify } from './harness.mjs';

const BIN = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
const STUB = fileURLToPath(new URL('../build/gh-stub.mjs', import.meta.url));

/** @param {Record<string, any>} extra @returns {any} */
const result = (extra) => ({
  status: 'fail',
  missing: [],
  blocking: [{ check: 'e2e', ...finding() }],
  loop: 0,
  release: null,
  ...extra,
});

describe('decide', () => {
  it('releases when every check passed and the version bump is prepared', () => {
    const d = decide(result({ status: 'pass', blocking: [], releaseReady: true }), 0);
    assert.equal(d.next, 'release');
    assert.deepEqual(d.file, []);
  });

  it('blocks when the release lead prepared no version bump', () => {
    const d = decide(
      result({ status: 'pass', blocking: [], releaseReady: false, release: null }),
      0,
    );
    assert.equal(d.next, 'blocked');
    assert.match(d.reason, /the release lead didn't prepare the version bump/);
  });

  it('blocks when a check never answered, or the workflow returned nothing', () => {
    assert.match(
      decide(result({ status: 'incomplete', missing: ['docs'] }), 0).reason,
      /docs check/,
    );
    assert.equal(decide(null, 0).next, 'blocked');
  });

  it('sends build-fixable findings back through Build, at most twice', () => {
    const first = decide(result({}), 0);
    assert.equal(first.next, 'fix');
    assert.equal(first.loop, 1);
    assert.equal(first.file.length, 1);
    assert.match(first.reason, /fix loop 1 of 2/);
    assert.equal(decide(result({}), 1).loop, 2);
    const last = decide(result({}), MAX_LOOPS);
    assert.equal(last.next, 'blocked');
    assert.deepEqual(last.file, []);
    assert.match(last.reason, /remain after 2 fix loops/);
  });

  it('blocks on a finding only you can fix, still filing the ones Build can', () => {
    const you = { check: 'observability', ...finding({ fixBy: 'you', title: 'No Sentry DSN' }) };
    const d = decide(result({ blocking: [{ check: 'e2e', ...finding() }, you] }), 0);
    assert.equal(d.next, 'blocked');
    assert.match(d.reason, /^No Sentry DSN: /);
    assert.equal(d.file.length, 1);
    assert.equal(d.loop, 1);
  });
});

describe('what the user is told of a drawn control that still fails', () => {
  const controls = [
    {
      control: 'list.sold',
      screen: 'list',
      does: 'shows "the sold"',
      note: 'the list stays `empty` $(x)',
    },
  ];
  const broken = result({ blocking: [{ check: 'browser-sweep', ...finding(), controls }] });

  it('names it, what went wrong, and what they can do', () => {
    const url = 'https://github.com/o/r/pull/41';
    const open = decide(broken, MAX_LOOPS, MAX_LOOPS, { url });
    assert.equal(open.next, 'blocked');
    assert.match(
      open.reason,
      /after 2 fix loops: 'shows 'the sold'' on the screen list \(list\.sold\): the list stays 'empty' \(x\)\./,
    );
    assert.ok(open.reason.includes(`say so in a comment on the release PR, ${url}, and then run`));
    const none = decide(broken, MAX_LOOPS).reason;
    assert.match(
      none,
      /can't be dropped yet, as that takes a comment on the release PR, and none is open/,
    );
    for (const reason of [open.reason, none]) {
      assert.match(
        reason,
        /say here what it should do instead, or run \/factory:verify to have it tried/,
      );
      assert.doesNotMatch(reason, /["`$]/);
    }
    assert.equal(decide(broken, 1).next, 'fix');
    const more = {
      ...broken,
      blocking: [...broken.blocking, finding({ title: 'Fix the export' })],
    };
    assert.match(decide(more, MAX_LOOPS).reason, /Also still blocking: Fix the export\./);
  });

  it('names one that failed when the check did not finish', () => {
    const half = {
      ...broken,
      status: /** @type {const} */ ('incomplete'),
      missing: ['browser-sweep'],
    };
    assert.match(decide(half, 0).reason, /didn't finish: .*This already failed: .*list\.sold/);
    assert.match(
      decide(result({ status: 'incomplete', missing: ['e2e'] }), 0).reason,
      /verify again$/,
    );
  });
});

describe('found-in-verify issues', () => {
  it('use the task-issue format with a loop marker and Build-ready labels', () => {
    const issue = findingIssue({ check: 'e2e', ...finding() }, 2, 0);
    assert.equal(issue.key, 'verify-l2-e2e-1');
    assert.equal(taskKey(issue.body), 'verify-l2-e2e-1');
    const parsed = parseTaskIssue(issue.body);
    assert.match(parsed.goal, /export handler throws/);
    assert.equal(parsed.verify, 'pnpm e2e -g "exports an empty screen"');
    assert.equal(parsed.risk, 'medium');
    assert.deepEqual(parsed.dependsOn, []);
    assert.ok(issue.labels.includes('factory:ready'));
    assert.ok(issue.labels.includes('factory:found-in-verify'));
    assert.ok(issue.labels.includes('risk:medium') && issue.labels.includes('area:web'));
    assert.ok(!issue.labels.includes('factory:planned'));
  });

  it('name every check that saw a merged finding (CP7)', () => {
    const issue = findingIssue(
      finding({
        check: 'e2e+observability+security-performance',
        title: "Register the /api routes before the page's catch-all",
      }),
      1,
      0,
    );
    assert.equal(issue.key, 'verify-l1-e2e-observability-security-performance-1');
    assert.equal(taskKey(issue.body), issue.key);
    assert.match(
      issue.body,
      /<!-- factory:found-in-verify loop=1 check=e2e\+observability\+security-performance -->/,
    );
    assert.match(
      issue.body,
      /Verify's e2e, observability and security-performance checks pass against staging/,
    );
    assert.match(
      issue.body,
      /found by Verify's e2e, observability and security-performance checks/,
    );
    const single = findingIssue(finding({ check: 'e2e' }), 1, 0);
    assert.equal(single.key, 'verify-l1-e2e-1');
    assert.match(single.body, /Verify's e2e check passes against staging/);
    const app = findingIssue(finding({ check: 'e2e', area: 'mobile' }), 1, 0, 'mobile');
    assert.match(app.body, /Verify's e2e check passes in the mobile preview/);
    assert.doesNotMatch(app.body, /staging/i);
    assert.ok(app.labels.includes('area:mobile'));
    const extension = findingIssue(finding({ area: 'extension' }), 1, 0, 'extension');
    assert.match(extension.body, /check passes against the extension built from `develop`/);
    assert.doesNotMatch(extension.body, /staging|sentry|phone/i);
    assert.ok(extension.labels.includes('area:extension'));
  });

  it('count loops from their markers, ignoring an earlier build-out', () => {
    const body = (/** @type {number} */ loop) => findingIssue(finding(), loop, 0).body;
    const issues = [
      { body: body(1), createdAt: '2026-12-16T10:00:00Z' },
      { body: body(2), createdAt: '2026-12-16T11:00:00Z' },
      { body: body(2), createdAt: '2026-11-01T11:00:00Z' },
      { body: 'not a verify issue', createdAt: '2026-12-16T12:00:00Z' },
    ];
    assert.equal(currentLoop(issues, ['2026-12-16T09:00:00Z', null]), 2);
    assert.equal(currentLoop(issues.slice(0, 1), ['2026-12-16T09:00:00Z', null]), 1);
    assert.equal(currentLoop([issues[2]], ['2026-12-16T09:00:00Z', null]), 0);
  });
});

describe('fix-loop.mjs', () => {
  /** @type {string} */
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'factory-fix-loop-'));
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ issues: [], prs: [] }));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** @param {any} verifyResult @param {string[]} [extra] */
  const run = (verifyResult, extra = []) => {
    writeFileSync(join(dir, 'result.json'), JSON.stringify(verifyResult));
    const out = spawnSync(
      process.execPath,
      [join(BIN, 'fix-loop.mjs'), '--result', join(dir, 'result.json'), ...extra],
      {
        encoding: 'utf8',
        cwd: dir,
        env: {
          ...process.env,
          FACTORY_GH_BIN: STUB,
          GH_STUB_DIR: dir,
          FACTORY_DIR: join(dir, 'factory'),
        },
      },
    );
    return { status: out.status, json: out.stdout ? JSON.parse(out.stdout) : null, out };
  };
  const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));

  it('files each build-fixable finding once, even when run twice', () => {
    const two = result({
      blocking: [
        { check: 'e2e', ...finding() },
        { check: 'docs', ...finding({ title: 'README start command fails', area: 'shared' }) },
      ],
    });
    const first = run(two);
    assert.equal(first.status, 0, first.out.stderr);
    assert.equal(first.json.next, 'fix');
    assert.equal(first.json.loop, 1);
    assert.deepEqual(
      first.json.issues.map((/** @type {any} */ i) => [i.number, i.created]),
      [
        [1, true],
        [2, true],
      ],
    );
    assert.match(first.json.warnings.join(), /no ledger here/);
    const filed = state().issues;
    assert.equal(filed.length, 2);
    assert.ok(filed[1].labels.includes('area:shared'));
    assert.match(filed[0].body, /factory:found-in-verify loop=1 check=e2e/);

    const again = run(two);
    assert.equal(again.status, 0);
    assert.deepEqual(
      again.json.issues.map((/** @type {any} */ i) => i.created),
      [false, false],
    );
    assert.equal(state().issues.length, 2);
  });

  it('records each new issue as ready in the ledger when there is one', () => {
    mkdirSync(join(dir, 'factory'));
    const init = spawnSync(
      process.execPath,
      [join(BIN, 'ledger.mjs'), 'init', '--product', 'demo', '--repo', 'o/r', '--platforms', 'web'],
      {
        encoding: 'utf8',
        cwd: dir,
        env: { ...process.env, FACTORY_DIR: join(dir, 'factory') },
      },
    );
    assert.equal(init.status, 0, init.stderr);
    const out = run(result({}));
    assert.equal(out.status, 0, out.out.stderr);
    assert.deepEqual(out.json.warnings, []);
    const ledger = JSON.parse(readFileSync(join(dir, 'factory', 'ledger.json'), 'utf8'));
    assert.deepEqual(
      ledger.issues.map((/** @type {any} */ i) => [i.number, i.state]),
      [[1, 'ready']],
    );
  });

  it('files nothing when releasing, blocked after two loops, or a dry run', () => {
    assert.equal(
      run(result({ status: 'pass', blocking: [], releaseReady: true })).json.next,
      'release',
    );
    assert.equal(run(result({ loop: 2 })).json.next, 'blocked');
    const dry = run(result({}), ['--dry-run']);
    assert.equal(dry.json.next, 'fix');
    assert.equal(dry.json.toFile, 1);
    assert.equal(state().issues.length, 0);
  });

  it('looks for an open release PR when a drawn control still fails after the last loop', () => {
    const sold = { control: 'list.sold', screen: 'list', does: 'shows the sold', note: 'nothing' };
    const stuck = result({
      loop: MAX_LOOPS,
      blocking: [{ check: 'browser-sweep', ...finding(), controls: [sold] }],
    });
    assert.match(run(stuck).json.reason, /can't be dropped yet/);
    const url = 'https://github.com/o/r/pull/41';
    const pr = { number: 41, url, state: 'OPEN', baseRefName: 'main', headRefName: 'develop' };
    const prs = [{ ...pr, labels: ['factory:release'], title: 'Release', body: '' }];
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ issues: [], prs }));
    const open = run(stuck);
    assert.equal(open.json.next, 'blocked', open.out.stderr);
    assert.ok(open.json.reason.includes(`a comment on the release PR, ${url}, `), open.json.reason);
  });

  it('exits 1 on an unreadable result and 2 without one', () => {
    writeFileSync(join(dir, 'result.json'), '{not json');
    const bad = spawnSync(
      process.execPath,
      [join(BIN, 'fix-loop.mjs'), '--result', join(dir, 'result.json')],
      { encoding: 'utf8' },
    );
    assert.equal(bad.status, 1);
    assert.equal(spawnSync(process.execPath, [join(BIN, 'fix-loop.mjs')]).status, 2);
  });
});

describe('the loop end to end, with stub agents', () => {
  /**
   * Runs Verify until it releases or blocks. `failing(run)` says whether the E2E check finds a
   * bug on that run; between runs Build fixes the filed issues (counted, not run).
   * @param {(run: number) => boolean} failing
   */
  async function loop(failing) {
    let fixLoops = 0;
    let builds = 0;
    for (let run = 1; run <= 5; run += 1) {
      const { result: verified } = await runVerify({ loop: fixLoops }, (call) =>
        call.check === 'e2e' && failing(run)
          ? { blocking: [finding()], warnings: [], evidence: [] }
          : undefined,
      );
      const d = decide(verified, fixLoops);
      if (d.next !== 'fix') return { ...d, runs: run, builds };
      fixLoops = d.loop;
      builds += 1;
    }
    throw new Error('the loop never ended');
  }

  it('all green: one run, straight to the release PR', async () => {
    const end = await loop(() => false);
    assert.deepEqual([end.next, end.runs, end.builds], ['release', 1, 0]);
  });

  it('one blocking finding: an issue, a Build, then Verify passes', async () => {
    const end = await loop((run) => run === 1);
    assert.deepEqual([end.next, end.runs, end.builds], ['release', 2, 1]);
  });

  it('still failing after two fix loops: blocked', async () => {
    const end = await loop(() => true);
    assert.deepEqual([end.next, end.runs, end.builds], ['blocked', 3, 2]);
  });
});

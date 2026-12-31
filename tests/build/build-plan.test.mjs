// @ts-check
// T41: Build's preconditions and the workflow's args, from what build-plan.mjs reads.
import assert from 'node:assert/strict';
import { GH } from '../../plugins/factory/scripts/lib/plugin.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assess, browserSteps } from '../../plugins/factory/scripts/build-plan.mjs';

const CLI = fileURLToPath(new URL('../../plugins/factory/scripts/build-plan.mjs', import.meta.url));
const OPTIONS = {
  plugin: '/p/factory',
  maxAgentCalls: 160,
  maxParallel: 6,
  now: '2026-12-16T10:00:00Z',
};

/**
 * A factory:task issue.
 * @param {number} number
 * @param {string[]} labels
 * @param {{ state?: string, dependsOn?: number[] }} [options]
 */
const task = (number, labels, { state = 'OPEN', dependsOn = [] } = {}) => ({
  number,
  title: `Issue ${number}`,
  state,
  labels: ['factory:task', ...labels].map((name) => ({ name })),
  body: `<!-- factory:task v1 key=k${number} -->\n## Goal\nx\n## Depends on\n${dependsOn.map((d) => `- #${d}`).join('\n') || 'None'}\n## Risk\nlow: x`,
});

/** @param {Partial<import('../../plugins/factory/scripts/build-plan.mjs').Facts>} [overrides] */
const facts = (overrides = {}) => ({
  repo: 'o/r',
  gate1: { state: 'passed', pr: 1 },
  gate1Merged: true,
  guard: { ok: true, detail: 'in o/r' },
  mainAhead: 0,
  developCi: {
    status: 'completed',
    conclusion: 'success',
    url: 'https://github.com/o/r/actions/runs/9',
  },
  protection: { ok: true, detail: 'protect-repo passed' },
  skills: { ok: true, detail: 'doctor passed' },
  issues: [
    task(2, ['factory:ready', 'risk:high', 'area:web']),
    task(3, ['factory:ready', 'risk:low', 'area:api'], { dependsOn: [2] }),
  ],
  prs: [],
  ...overrides,
});

describe('build-plan assess', () => {
  it('passes every check and lists the ready issues with their risk, areas and dependencies', () => {
    const result = assess(facts(), OPTIONS);
    assert.equal(result.ok, true);
    assert.ok(result.checks.every((c) => c.ok && c.fix === ''));
    assert.deepEqual(result.args, {
      repo: 'o/r',
      plugin: '/p/factory',
      issues: [
        {
          number: 2,
          title: 'Issue 2',
          kind: 'feat',
          dependsOn: [],
          risk: 'high',
          areas: ['web'],
          pr: 0,
          branch: '',
        },
        {
          number: 3,
          title: 'Issue 3',
          kind: 'feat',
          dependsOn: [2],
          risk: 'low',
          areas: ['api'],
          pr: 0,
          branch: '',
        },
      ],
      done: [],
      blocked: [],
      maxAgentCalls: 160,
      maxParallel: 6,
      reviewRounds: 3,
      fixRounds: 2,
      fixAttempts: 3,
      now: '2026-12-16T10:00:00Z',
    });
    assert.deepEqual(result.waves, [[2], [3]]);
  });

  it('reads the area mobile back from its label', () => {
    const issues = [task(2, ['factory:ready', 'risk:high', 'area:mobile', 'area:shared'])];
    const args = assess(facts({ issues }), OPTIONS).args;
    assert.deepEqual(args?.issues[0].areas, ['mobile', 'shared']);
  });

  it('reads the area extension back from its label', () => {
    const issues = [task(2, ['factory:ready', 'risk:low', 'area:extension'])];
    assert.deepEqual(assess(facts({ issues }), OPTIONS).args?.issues[0].areas, ['extension']);
  });

  it("doesn't send the owner to change protection it couldn't read", () => {
    const protection = { ok: false, unread: true, detail: "GitHub couldn't be read" };
    const { checks } = assess(facts({ protection }), OPTIONS);
    const [failed, ...others] = checks.filter((c) => !c.ok);
    assert.deepEqual([failed?.id, others], ['protection', []]);
    assert.match(failed?.fix ?? '', /again once GitHub answers/);
  });

  it("passes on what a cloud session couldn't read, and only then", () => {
    const warnings = ["environment production (main only) — couldn't be read from a cloud session"];
    const protection = { ok: true, detail: 'protect-repo passed', warnings };
    const result = assess(facts({ protection }), OPTIONS);
    assert.deepEqual(result.warnings, warnings);
    assert.ok(result.checks.every((c) => c.ok));
    assert.ok(!('warnings' in assess(facts(), OPTIONS)));
  });

  it('counts closed issues and issues with a merged PR as done, and closes the latter', () => {
    const result = assess(
      facts({
        issues: [
          task(2, [], { state: 'CLOSED' }),
          task(3, ['factory:in-progress']),
          task(5, ['factory:in-progress'], { state: 'CLOSED' }),
          task(4, ['factory:ready'], { dependsOn: [2, 3] }),
        ],
        prs: [{ number: 40, state: 'MERGED', headRefName: 'feat/3', body: 'Closes #3\n\nDone.' }],
      }),
      OPTIONS,
    );
    assert.deepEqual(result.args.done, [2, 3, 5]);
    assert.deepEqual(
      result.args.issues.map((i) => i.number),
      [4],
    );
    assert.deepEqual(result.fixups, [
      {
        issue: 3,
        pr: 40,
        command: `${GH} issue edit 3 --repo o/r --remove-label factory:in-progress && ${GH} issue close 3 --repo o/r --reason completed --comment "Merged into develop in #40; it ships with the next release."`,
      },
      {
        issue: 5,
        pr: 0,
        command: `${GH} issue edit 5 --repo o/r --remove-label factory:in-progress`,
      },
    ]);
  });

  it('continues an in-progress issue on its open PR', () => {
    const result = assess(
      facts({
        issues: [task(5, ['factory:in-progress', 'risk:medium'])],
        prs: [
          { number: 50, state: 'CLOSED', headRefName: 'feat/5-old', body: 'Fixes #5' },
          { number: 51, state: 'OPEN', headRefName: 'feat/5-export', body: 'closes #5' },
        ],
      }),
      OPTIONS,
    );
    assert.deepEqual(result.args.issues[0], {
      number: 5,
      title: 'Issue 5',
      kind: 'feat',
      dependsOn: [],
      risk: 'medium',
      areas: [],
      pr: 51,
      branch: 'feat/5-export',
    });
  });

  it('marks the draft PR of an issue that is ready again ready for review', () => {
    // T36: blocking #26 turned its PR into a draft; relabelled ready, Build couldn't merge it.
    const result = assess(
      facts({
        issues: [task(6, ['factory:ready']), task(7, ['factory:in-progress'])],
        prs: [
          { number: 60, state: 'OPEN', headRefName: 'feat/6-x', body: 'Closes #6', isDraft: true },
          { number: 70, state: 'OPEN', headRefName: 'feat/7-y', body: 'Closes #7', isDraft: false },
        ],
      }),
      OPTIONS,
    );
    assert.deepEqual(result.fixups, [
      {
        issue: 6,
        pr: 60,
        command: `${GH} pr ready 60 --repo o/r`,
        ifItFails: 'Press "Ready for review" on https://github.com/o/r/pull/60',
      },
    ]);
    assert.deepEqual(
      result.args.issues.map((i) => [i.number, i.pr]),
      [
        [6, 60],
        [7, 70],
      ],
    );
  });

  it("leaves a blocked issue's draft PR as it is", () => {
    const result = assess(
      facts({
        issues: [task(6, ['factory:blocked', 'factory:ready'])],
        prs: [
          { number: 60, state: 'OPEN', headRefName: 'feat/6-x', body: 'Closes #6', isDraft: true },
        ],
      }),
      OPTIONS,
    );
    assert.deepEqual(result.fixups, []);
    assert.deepEqual(result.blocked, [{ number: 6, title: 'Issue 6' }]);
  });

  it('gives what Verify found and bugs a fix: PR title, and every other task feat:', () => {
    const result = assess(
      facts({
        issues: [
          task(2, ['factory:ready']),
          task(3, ['factory:ready', 'factory:found-in-verify']),
          task(4, ['factory:ready', 'bug']),
        ],
      }),
      OPTIONS,
    );
    assert.deepEqual(
      result.args.issues.map((i) => [i.number, i.kind]),
      [
        [2, 'feat'],
        [3, 'fix'],
        [4, 'fix'],
      ],
    );
  });

  it('leaves blocked and planned issues out, and shows what their dependents wait for', () => {
    const result = assess(
      facts({
        issues: [
          task(2, ['factory:blocked']),
          task(3, ['factory:ready'], { dependsOn: [2] }),
          task(4, ['factory:planned']),
          task(5, ['factory:ready']),
        ],
      }),
      OPTIONS,
    );
    assert.deepEqual(result.blocked, [{ number: 2, title: 'Issue 2' }]);
    assert.deepEqual(result.args.blocked, result.blocked, 'the workflow reports them too (CP6)');
    assert.deepEqual(result.waves, [[5]]);
    assert.deepEqual(result.skipped, [{ number: 3, reason: 'depends on #2, which is blocked' }]);
    assert.equal(result.ok, true);
  });

  it('fails each precondition with the one thing that fixes it', () => {
    const result = assess(
      facts({
        guard: { ok: false, detail: 'this checkout is o/other, not o/r' },
        gate1: { state: 'pending', pr: 1 },
        mainAhead: 2,
        developCi: {
          status: 'in_progress',
          conclusion: '',
          url: 'https://github.com/o/r/actions/runs/77',
        },
        protection: { ok: false, detail: 'protect-repo --check reported settings to fix (exit 1)' },
        skills: { ok: false, detail: 'doctor reported missing skills or tools (exit 1)' },
      }),
      OPTIONS,
    );
    assert.equal(result.ok, false);
    const fixes = Object.fromEntries(result.checks.filter((c) => !c.ok).map((c) => [c.id, c.fix]));
    assert.deepEqual(Object.keys(fixes), [
      'guard',
      'gate1',
      'develop-has-main',
      'develop-ci',
      'protection',
      'skills',
    ]);
    assert.match(fixes.guard ?? '', /new Claude Code session in the product folder/);
    assert.match(
      fixes['develop-has-main'] ?? '',
      /git merge --no-edit origin\/main && git push origin develop/,
    );
    assert.equal(fixes['develop-ci'], `Wait for it: ${GH} run watch 77 --repo o/r --exit-status`);
    assert.match(fixes.protection ?? '', /protect-repo\.mjs" o\/r yourself/);
    const steps = 'In a browser: import the rulesets.';
    const cloud = { ok: false, detail: 'x', steps };
    assert.equal(
      assess(facts({ protection: cloud }), OPTIONS).checks.find((c) => c.id === 'protection')?.fix,
      steps,
    );
  });

  it("names what isn't protected, and in a cloud session how to put it right in a browser", () => {
    const wrong = ['ruleset factory-main — missing', 'secret scanning and push protection — off'];
    const steps = browserSteps(wrong, 'o/r');
    assert.match(steps, /Here only factory-main is needed/);
    const unread = browserSteps(["ruleset factory-main — its bypass list can't be read"], 'o/r');
    assert.match(unread, /\(1\) On .* open factory-main and see that its bypass list is empty/);
    assert.doesNotMatch(unread, /delete|Import/);
    const changed = browserSteps(['ruleset factory-develop — enforcement is disabled'], 'o/r');
    assert.match(
      changed,
      /\(1\) On .*o\/r\/settings\/rules, delete factory-develop:.*\(2\) Import/,
    );
    assert.match(changed, /Here only factory-develop is needed/);
    assert.match(steps, /\(1\) Import the two rulesets\..*github\.com\/o\/r\/settings\/rules/);
    assert.match(steps, /\(2\) On https:\/\/github\.com\/o\/r\/settings\/security_analysis/);
    assert.doesNotMatch(steps, /\{\{|environments|protect-repo\.mjs/);
  });

  it('waits for a sync-develop run still going, and merges on top of origin otherwise (T36)', () => {
    const fix = (/** @type {any} */ syncDevelop) =>
      assess(facts({ mainAhead: 1, syncDevelop }), OPTIONS).checks.find(
        (c) => c.id === 'develop-has-main',
      )?.fix;
    assert.equal(
      fix({ databaseId: 55, status: 'in_progress', conclusion: '', url: 'u' }),
      'Wait for sync-develop, which merges main into develop after each push to main: ' +
        `${GH} run watch 55 --repo o/r --exit-status`,
    );
    for (const run of [
      null,
      { databaseId: 55, status: 'completed', conclusion: 'failure', url: 'u' },
    ])
      assert.match(
        fix(run) ?? '',
        /git switch develop && git merge --ff-only origin\/develop && git merge --no-edit origin\/main/,
      );
  });

  it("stops before launching when Windows can't hold a worktree's git folder this deep (T36)", () => {
    const at = (/** @type {string} */ platform, /** @type {number} */ worktreeGitDir) =>
      assess(facts({ platform, worktreeGitDir }), OPTIONS).checks.find(
        (c) => c.id === 'worktree-path',
      );
    assert.equal(at('win32', 220)?.ok, true);
    assert.equal(at('linux', 300)?.ok, true);
    const deep = at('win32', 251);
    assert.equal(deep?.ok, false);
    assert.match(deep?.detail ?? '', /251 characters; Git for Windows stops above 220/);
    assert.match(deep?.fix ?? '', /git clone https:\/\/github\.com\/o\/r\.git C:\\code\\r/);
    assert.match(deep?.fix ?? '', /run \/factory:resume there/);
  });

  it("stops before launching when git can't name a commit's author here (T36)", () => {
    const identity = (/** @type {boolean} */ gitIdentity) =>
      assess(facts({ gitIdentity }), OPTIONS).checks.find((c) => c.id === 'git-identity');
    assert.equal(identity(true)?.ok, true);
    const none = identity(false);
    assert.equal(none?.ok, false);
    assert.match(none?.detail ?? '', /git has no author name and email here/);
    assert.match(none?.fix ?? '', /git config --global user\.name/);
    assert.match(none?.fix ?? '', /users\.noreply\.github\.com/);
  });

  it('notices a gate 1 the ledger passed but GitHub never merged', () => {
    const result = assess(facts({ gate1Merged: false }), OPTIONS);
    const gate1 = result.checks.find((c) => c.id === 'gate1');
    assert.equal(gate1?.ok, false);
    assert.match(gate1?.detail ?? '', /spec PR #1 isn't merged on GitHub/);
  });

  it('rejects a dependency cycle', () => {
    const result = assess(
      facts({
        issues: [
          task(2, ['factory:ready'], { dependsOn: [3] }),
          task(3, ['factory:ready'], { dependsOn: [2] }),
        ],
      }),
      OPTIONS,
    );
    assert.equal(result.ok, false);
    assert.match(
      result.checks.find((c) => c.id === 'dependencies')?.detail ?? '',
      /cycle: #2 → #3 → #2/,
    );
  });

  describe('the budget', () => {
    /** @param {number} n @param {number[]} issues @param {number | null} used */
    const recorded = (n, issues, used) => ({
      ...{ id: `build-${n}`, issues, limit: 160, used, comment: n },
      ...{ startedAt: `2026-12-1${n}T00:00:00Z`, endedAt: null },
    });
    /** @param {object} spending @param {number | null} [given] @param {object} [more] */
    const plan = (spending, given = null, more = {}) => {
      const result = assess(
        facts({ spending: { approved: null, runs: [], ...spending }, ...more }),
        { ...OPTIONS, maxAgentCalls: given },
      );
      const budget = result.checks.find((c) => c.id === 'budget');
      return { ...result, check: /** @type {NonNullable<typeof budget>} */ (budget) };
    };

    it("is the approved number less what this cycle's runs used", () => {
      const all = plan({ approved: 360 });
      assert.equal(all.args.maxAgentCalls, 360);
      const after = plan({ approved: 360, runs: [recorded(1, [2, 3], 200)] });
      assert.equal(after.args.maxAgentCalls, 160);
      // #2 is high (8) and #3 is low (3): 1.5 times 11, rounded up.
      assert.deepEqual(after.budget, {
        ...{ approved: 360, used: 200, usedIsExact: true },
        ...{ expected: 17, limit: 160, enough: true },
      });
      assert.equal(plan({ approved: 40, runs: [recorded(1, [2], 30)] }).budget.enough, false);
    });

    it("doesn't charge a run cut off early for what the next one built", () => {
      const issues = [2, 3].map((n) => task(n, ['risk:high'], { state: 'CLOSED' }));
      const left = task(4, ['factory:ready', 'risk:low']);
      const prs = [2, 3].map((n) => ({
        ...{ number: 40 + n, state: 'MERGED', headRefName: `feat/${n}`, body: `Closes #${n}` },
        createdAt: '2026-12-12T09:00:00Z',
      }));
      const runs = [recorded(1, [2, 3, 4], null), recorded(2, [2, 3, 4], 50)];
      const { budget, check } = plan({ approved: 100, runs }, null, {
        issues: [...issues, left],
        prs,
      });
      assert.deepEqual([budget.used, budget.usedIsExact, budget.limit], [50, false, 50]);
      assert.match(check.detail, /100 approved, about 50 used/);
      assert.equal(budget.unended, undefined);
      // Alone, it's charged for what it finished.
      const alone = plan({ approved: 100, runs: runs.slice(0, 1) }, null, { issues, prs });
      assert.equal(alone.budget.used, 24);
      assert.deepEqual(alone.budget.unended, { id: 'build-1', startedAt: runs[0].startedAt });
    });

    it('stops when the cheapest issue it could start costs more than what is left', () => {
      // #2 is high and on the web: 1 to implement, 4 reviewers, the merge and a block record.
      const spent = (/** @type {number} */ used) =>
        plan({ approved: 100, runs: [recorded(1, [2], used)] });
      assert.equal(spent(93).check.ok, true);
      const { check, ok } = spent(94);
      assert.deepEqual([check.ok, ok], [false, false]);
      assert.match(
        check.detail,
        /Build may use 6 more agent calls: 100 approved, 94 used\. .*at least 7/,
      );
      assert.match(check.fix, /run \/factory:build --max-agent-calls 17 yourself/);
      assert.equal(spent(250).budget.limit, 0);
      // With nothing left to build, there's nothing to pay for.
      const done = { issues: [task(2, [], { state: 'CLOSED' })] };
      const { nothingToBuild } = plan({ approved: 40, runs: [recorded(1, [2], 40)] }, null, done);
      assert.equal(nothingToBuild, true);
    });

    it('takes the number the owner gives for one run, whatever is left', () => {
      const runs = [recorded(1, [2], 100)];
      const given = plan({ approved: 100, runs }, 30);
      assert.deepEqual([given.ok, given.args.maxAgentCalls, given.budget.used], [true, 30, 100]);
      const unusable = plan({ error: 'its issues must be a list' }, 30);
      assert.deepEqual([unusable.ok, unusable.budget.used], [true, null]);
      // Without the runs' record no run can start, whatever the owner allows.
      const unread = { error: 'two comments record Build run build-1', runsUnread: true };
      const { ok, check, budget } = plan(unread, 30);
      assert.deepEqual([ok, check.detail, check.fix], [false, unread.error, 'Put that right.']);
      assert.deepEqual([budget.used, budget.usedIsExact], [null, false]);
    });

    it('keeps 160 a run without an approved number, and says if the plan needs more', () => {
      const old = plan({ runs: [recorded(1, [2], 150)] });
      assert.deepEqual([old.args.maxAgentCalls, old.budget.enough], [160, true]);
      assert.match(old.check.detail, /at most 160 agent calls a run/);
      const many = Array.from({ length: 14 }, (_, n) =>
        task(n + 2, ['factory:ready', 'risk:high']),
      );
      const { budget, ok } = plan({}, null, { issues: many });
      assert.deepEqual([budget.expected, budget.enough, ok], [168, false, true]);
    });

    it('stops when the approval or the runs cannot be used', () => {
      const { ok, check } = plan({ error: 'two comments record Build run build-1' });
      assert.deepEqual([ok, check.ok], [false, false]);
      assert.equal(check.detail, 'two comments record Build run build-1');
    });
  });

  it('says when nothing is left to build', () => {
    const result = assess(facts({ issues: [task(2, [], { state: 'CLOSED' })] }), OPTIONS);
    assert.equal(result.ok, false);
    assert.equal(result.nothingToBuild, true);
    assert.ok(result.checks.every((c) => c.ok));
  });
});

describe('build-plan.mjs', () => {
  it('refuses bad usage, and a folder with no ledger', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-plan-'));
    try {
      const run = (/** @type {string[]} */ args) =>
        spawnSync(process.execPath, [CLI, ...args], {
          encoding: 'utf8',
          cwd: dir,
          env: { ...process.env, FACTORY_DIR: join(dir, 'none') },
        });
      assert.equal(run(['--max-parallel', '0']).status, 2);
      assert.equal(run(['--bogus']).status, 2);
      const none = run([]);
      assert.equal(none.status, 1);
      assert.match(JSON.parse(none.stdout).error, /no factory ledger here/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

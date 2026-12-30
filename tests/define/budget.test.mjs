// @ts-check
// T35: the budget estimate for a plan, and the cuts it proposes when a plan is over the cap.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESTIMATES, estimate } from '../../plugins/factory/scripts/budget.mjs';

const BUDGET = fileURLToPath(new URL('../../plugins/factory/scripts/budget.mjs', import.meta.url));

/**
 * @param {string} key
 * @param {'low' | 'medium' | 'high'} risk
 * @param {string[]} [dependsOn]
 * @returns {any}
 */
const issue = (key, risk, dependsOn = []) => ({
  key,
  title: `Build ${key}`,
  goal: 'x',
  acceptance: ['x'],
  verify: 'pnpm test',
  likelyFiles: [`apps/web/src/${key}.ts`],
  spec: 'spec/SPEC.md',
  dependsOn,
  risk,
  riskReason: 'x',
  areas: ['web'],
});

describe('budget', () => {
  it('counts agent calls by risk and compares them with the cap', () => {
    const result = estimate([
      issue('a', 'low'),
      issue('b', 'medium', ['a']),
      issue('c', 'high', ['b']),
    ]);
    const build = ESTIMATES.perIssue.low + ESTIMATES.perIssue.medium + ESTIMATES.perIssue.high;
    assert.deepEqual(result.calls, {
      define: ESTIMATES.define,
      build,
      verify: ESTIMATES.verify,
      total: ESTIMATES.define + build + ESTIMATES.verify,
    });
    assert.deepEqual(result.issues, { total: 3, low: 1, medium: 1, high: 1 });
    assert.equal(result.over, false);
    assert.equal(result.buildBudget, 40);
    assert.deepEqual(result.cuts, []);
    assert.match(result.markdown, /≈ \d+ agent calls\*\*: 3 issues \(1 low, 1 medium, 1 high\)/);
    assert.match(result.markdown, /against the 30% cap\./);
    assert.match(result.markdown, /Starting estimates/);
  });

  it('over the cap, cuts issues nothing depends on, the most expensive first', () => {
    const e = { ...ESTIMATES, weeklyAgentCalls: 100, define: 5, verify: 5, cap: 0.3 };
    // 5 + 5 + (3 + 8 + 8 + 8) = 37 > 30; the root `a` and `b` (depended on) are never cut.
    const issues = [
      issue('a', 'low'),
      issue('b', 'high', ['a']),
      issue('c', 'high', ['b']),
      issue('d', 'high', ['a']),
    ];
    const result = estimate(issues, e);
    assert.equal(result.over, true);
    assert.deepEqual(
      result.cuts.map((c) => c.key),
      ['d'],
    );
    assert.equal(result.shareAfterCuts, 0.29);
    assert.match(result.markdown, /Over the cap\.\*\* Leaving out `d`/);
  });

  it('asks for half as much again as the estimate for Build, and at least 40', () => {
    const plan = (/** @type {number} */ high, /** @type {number} */ low = 0) =>
      estimate([
        ...Array.from({ length: high }, (_, n) => issue(`h${n}`, 'high')),
        ...Array.from({ length: low }, (_, n) => issue(`l${n}`, 'low')),
      ]);
    const big = plan(30);
    assert.deepEqual([big.calls.build, big.buildBudget], [240, 360]);
    assert.match(big.markdown, /Merging approves at most 360 agent calls for Build/);
    // Both shares, and only the estimate counts for the cap.
    assert.deepEqual([big.share, big.shareAtMost], [0.429, 0.619]);
    assert.match(big.markdown, /≈ 43% of a week's allowance[\s\S]*≈ 62% of a week's allowance/);
    const close = plan(18);
    assert.deepEqual([close.over, close.shareAtMost > close.cap], [false, true]);
    assert.equal(plan(2, 5).buildBudget, 47, 'rounded up from 46.5');
    assert.equal(plan(0, 1).buildBudget, 40);
  });

  it('writes the approval file for a cycle and its issue numbers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-budget-'));
    const path = join(dir, 'spec', 'cycles', 'due-dates', 'approval.json');
    const plan = { issues: [issue('a', 'low'), issue('b', 'medium', ['a'])] };
    const run = (/** @type {string[]} */ ...args) =>
      spawnSync(process.execPath, [BUDGET, '--plan', 'plan.json', ...args], {
        ...{ cwd: dir, encoding: 'utf8' },
      });
    try {
      writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan));
      for (const [cycle, issues] of [
        ['due-dates', '12'],
        ['due-dates', '12,12'],
        ['due-dates', '12,x'],
        ['Due dates', '12,13'],
        ['../x', '12,13'],
      ]) {
        const out = run('--cycle', cycle, '--issues', issues);
        assert.equal(out.status, 1, `${cycle} ${issues}`);
        assert.equal(JSON.parse(out.stdout).ok, false);
      }
      assert.ok(!existsSync(join(dir, 'spec')));
      assert.equal(run('--cycle', 'due-dates').status, 2);
      const out = run('--cycle', 'due-dates', '--issues', '12,13');
      assert.equal(JSON.parse(out.stdout).approval, 'spec/cycles/due-dates/approval.json');
      const written = JSON.parse(readFileSync(path, 'utf8'));
      assert.deepEqual(written, { cycle: 'due-dates', issues: [12, 13], buildBudget: 40 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs as a CLI on a plan file, and rejects an invalid plan', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-budget-'));
    try {
      writeFileSync(join(dir, 'ok.json'), JSON.stringify({ issues: [issue('a', 'low')] }));
      writeFileSync(join(dir, 'bad.json'), JSON.stringify({ issues: [issue('a', 'low', ['a'])] }));
      const ok = spawnSync(process.execPath, [BUDGET, '--plan', join(dir, 'ok.json')], {
        encoding: 'utf8',
      });
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(JSON.parse(ok.stdout).issues.total, 1);
      const bad = spawnSync(process.execPath, [BUDGET, '--plan', join(dir, 'bad.json')], {
        encoding: 'utf8',
      });
      assert.equal(bad.status, 1);
      assert.match(JSON.parse(bad.stdout).problems[0], /depends on itself/);
      assert.equal(spawnSync(process.execPath, [BUDGET], { encoding: 'utf8' }).status, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

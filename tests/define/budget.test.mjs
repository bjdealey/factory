// @ts-check
// T35: the budget estimate for a plan, and the cuts it proposes when a plan is over the cap.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESTIMATES, estimate } from '../../plugins/factory/bin/budget.mjs';

const BUDGET = fileURLToPath(new URL('../../plugins/factory/bin/budget.mjs', import.meta.url));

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
    assert.equal(result.buildRuns, 1);
    assert.deepEqual(result.cuts, []);
    assert.match(result.markdown, /≈ \d+ agent calls\*\*: 3 issues \(1 low, 1 medium, 1 high\)/);
    assert.match(result.markdown, /against the 30% cap\. Build fits in one run/);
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

  it('says when a plan needs more than one Build run', () => {
    const many = Array.from({ length: 25 }, (_, n) => issue(`i${n}`, 'high'));
    const result = estimate(many);
    assert.equal(result.buildRuns, 2);
    assert.match(result.markdown, /takes about 2 runs/);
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

// @ts-check
// T35: the budget estimate for a plan, and the cuts it proposes when a plan is over the cap.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESTIMATES, estimate, removalsPart } from '../../plugins/factory/scripts/budget.mjs';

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

  describe('the tests a plan removes', () => {
    const LIST = 'apps/web/src/list.test.tsx';
    const sorts = { file: LIST, test: 'sorts by price', why: 'the list is replaced' };
    const whole = { file: 'apps/web/e2e/old.spec.ts', test: null, why: 'the page goes' };
    // b comes after c, which it depends on: create-issues makes them in the order a, c, b.
    const plan = {
      issues: [
        issue('a', 'low'),
        { ...issue('b', 'medium', ['c']), removesTests: [sorts, whole] },
        { ...issue('c', 'low'), removesTests: [{ ...sorts, test: 'sorts by name' }] },
      ],
    };
    const PATH = 'spec/cycles/due-dates/approval.json';

    /** @param {(run: (issues?: string) => { status: number | null, out: any }, dir: string) => void} use */
    function inProduct(use) {
      const dir = mkdtempSync(join(tmpdir(), 'factory-budget-'));
      try {
        for (const file of [LIST, whole.file]) {
          mkdirSync(join(dir, file, '..'), { recursive: true });
          writeFileSync(join(dir, file), '');
        }
        writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan));
        use((issues) => {
          const approve = issues === undefined ? [] : ['--cycle', 'due-dates', '--issues', issues];
          const ran = spawnSync(process.execPath, [BUDGET, '--plan', 'plan.json', ...approve], {
            ...{ cwd: dir, encoding: 'utf8' },
          });
          return { status: ran.status, out: JSON.parse(ran.stdout) };
        }, dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it('go in the approval, by issue number, and are printed for the spec PR', () => {
      inProduct((run, dir) => {
        // In any order: each number comes with its key.
        const { status, out } = run('b=14,a=12,c=#13');
        assert.equal(status, 0, JSON.stringify(out));
        assert.deepEqual(JSON.parse(readFileSync(join(dir, PATH), 'utf8')), {
          ...{ cycle: 'due-dates', issues: [14, 12, 13], buildBudget: 40 },
          removals: {
            13: [{ file: LIST, test: 'sorts by name' }],
            14: [
              { file: LIST, test: 'sorts by price' },
              { file: whole.file, test: null },
            ],
          },
        });
        assert.match(out.removes, /^## Tests this removes\n/);
        const rows = out.removes.split('\n').filter((/** @type {string} */ l) => /#\d/.test(l));
        assert.deepEqual(rows, [
          `| #13 | \`sorts by name\` | \`${LIST}\` | the list is replaced |`,
          `| #14 | \`sorts by price\` | \`${LIST}\` | the list is replaced |`,
          `| #14 | the whole file | \`${whole.file}\` | the page goes |`,
        ]);
        assert.ok(!('removes' in run().out), 'no list before there are issue numbers');
      });
    });

    it('are refused unless every issue has its number, and nothing is written', () => {
      inProduct((run, dir) => {
        for (const [issues, problem] of /** @type {const} */ ([
          // Numbers alone don't say which issue may remove what.
          ['12,13,14', /which number is whose.*a=12/],
          ['a=12,c=13', /no number for "b"/],
          ['a=12,13,b=14', /every number.*or none/],
          ['a=12,c=13,b=14,d=15', /"d", which isn't in the plan/],
          ['a=12,c=13,d=14', /"d", which isn't in the plan/],
          ['a=12,c=13,b=14,b=15', /"b" twice/],
          ['a=12,c=13,b=13', /lists an issue twice/],
          ['a=12,c=13,b=', /list of issue numbers/],
        ])) {
          const { status, out } = run(issues);
          assert.equal(status, 1, issues);
          assert.equal(out.ok, false);
          assert.match(out.problems.join(), problem, issues);
        }
        assert.ok(!existsSync(join(dir, 'spec')));
      });
    });

    it('have nothing to print when there are none', () => {
      assert.equal(removalsPart([issue('a', 'low')], new Map([['a', 12]])), '');
    });

    it("can't break the table, hide text or call anyone with what a plan says", () => {
      const row = (/** @type {object} */ more) => {
        const planned = { ...issue('a', 'low'), removesTests: [{ ...sorts, ...more }] };
        const lines = removalsPart([planned], new Map([['a', 12]])).split('\n');
        assert.equal(lines.filter((l) => l.startsWith('| #')).length, 1);
        return lines.at(-1);
      };
      assert.equal(
        row({ test: 'a | b <App /> @smoke' }),
        `| #12 | \`a \\| b <App /> @smoke\` | \`${LIST}\` | the list is replaced |`,
      );
      assert.match(row({ test: '`x` and ``y``' }) ?? '', /\| ``` `x` and ``y`` ``` \|/);
      assert.ok(
        row({ why: 'a | b \\| <!-- c *d* [e](f) `g` ~h~ &lt;' })?.endsWith(
          '| a \\| b \\\\\\| \\<!-- c \\*d\\* \\[e\\](f) \\`g\\` \\~h\\~ \\&lt; |',
        ),
      );
      assert.ok(
        row({ why: 'closes #5, ask @octo' })?.endsWith('closes #&#8203;5, ask @&#8203;octo |'),
      );
    });

    it('throws for an issue without a number, and leaves none out', () => {
      const planned = { ...issue('a', 'low'), removesTests: [sorts] };
      assert.throws(() => removalsPart([planned], new Map()), /no number for "a"/);
    });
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

// @ts-check
// T32: the plan check, the task-issue format, and create-issues against a stubbed gh.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkPlan,
  parseTaskIssue,
  renderTaskIssue,
  taskKey,
  taskLabels,
} from '../../plugins/factory/scripts/lib/task-issue.mjs';

const BIN = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
const STUB = fileURLToPath(new URL('gh-stub.mjs', import.meta.url));

/**
 * @param {string} key
 * @param {string[]} [dependsOn]
 * @param {Record<string, unknown>} [extra]
 */
const issue = (key, dependsOn = [], extra = {}) => ({
  key,
  title: `Build ${key}`,
  goal: `The ${key} part works.`,
  acceptance: [`${key} does its job`, 'it has a test'],
  verify: `pnpm exec vitest run --passWithNoTests=false apps/web/src/${key}.test.ts`,
  likelyFiles: [`apps/web/src/${key}.ts`, `apps/web/src/${key}.test.ts`],
  spec: `spec/SPEC.md#${key}`,
  dependsOn,
  risk: 'low',
  riskReason: 'isolated logic with tests',
  areas: ['web'],
  ...extra,
});

describe('checkPlan', () => {
  it('orders issues so dependencies come first, keeping plan order otherwise', () => {
    const result = checkPlan({
      issues: [issue('ui', ['api']), issue('docs'), issue('api', ['model']), issue('model')],
    });
    assert.ok(result.ok);
    assert.deepEqual(
      result.ordered.map((i) => i.key),
      ['docs', 'model', 'api', 'ui'],
    );
  });

  it('rejects a verify command that passes when no test runs', () => {
    const check = (/** @type {string} */ verify) =>
      checkPlan({ issues: [issue('a', [], { verify })] });
    for (const verify of [
      'pnpm --filter web test -- src/a.test.ts',
      'pnpm --filter ./apps/mobile test',
      'pnpm -F web run test src/a.test.ts',
      'pnpm test -- src/a.test.ts',
      'pnpm exec vitest run apps/web/src/a.test.ts',
      'pnpm --filter ./apps/mobile exec jest src/a.test.ts',
      'pnpm --filter ./apps/mobile exec jest',
      'pnpm --filter ./apps/mobile test -- --passWithNoTests=false src/a.test.ts',
      'pnpm test -- --passWithNoTests=false src/a.test.ts',
      'pnpm -C apps/mobile test a.test.ts',
      'cd apps/mobile && pnpm test',
      '(cd apps/mobile && pnpm test)',
      'CI=1 pnpm test src/a.test.ts',
      'npx vitest@latest run a',
      'pnpm -s test src/a.test.ts',
      'npm test -- src/a.test.ts',
      'pnpm exec vitest run --passWithNoTests=false a && pnpm --filter ./apps/mobile test b',
      'pnpm exec vitest run --passWithNoTests=false -t zzz src',
      'pnpm exec vitest run apps/extension/src/worker.test.ts',
      'pnpm e2e -- settings --pass-with-no-tests',
      'pnpm build && pnpm e2e -- settings --list',
      'pnpm e2e -- settings --shard=2/2',
      'pnpm exec playwright test --only-changed',
    ]) {
      const result = check(verify);
      assert.ok(!result.ok, verify);
      assert.match(
        result.problems[0] ?? '',
        /^"a": .*passes when no test runs\. Use "pnpm exec vitest/,
      );
    }
    for (const verify of [
      'pnpm test',
      'pnpm test && pnpm build',
      'pnpm test\npnpm build',
      'pnpm test 2>&1',
      'pnpm test # all of them',
      'cd . && pnpm test',
      'pnpm exec vitest run --reporter verbose',
      'pnpm exec jest --config jest.config.mjs',
      'pnpm test -- --coverage',
      'pnpm exec vitest run',
      'pnpm e2e -- export.spec.ts',
      'pnpm build && pnpm e2e -- settings',
      'pnpm exec vitest run --passWithNoTests=false apps/extension/src/worker.test.ts',
      'pnpm factory:check',
      'pnpm exec vitest run --passWithNoTests=false apps/web/src/a.test.ts',
      'pnpm --filter ./apps/mobile exec jest --passWithNoTests=false src/a.test.ts',
    ])
      assert.ok(check(verify).ok, verify);
  });

  it('takes the area extension, alone or with shared, labels it, and names one it does not know', () => {
    for (const areas of [['extension'], ['extension', 'shared']]) {
      const result = checkPlan({ issues: [issue('a', [], { areas })] });
      assert.ok(result.ok);
      const labels = taskLabels(result.ordered[0]).filter((name) => name.startsWith('area:'));
      assert.deepEqual(
        labels,
        areas.map((area) => `area:${area}`),
      );
    }
    const other = checkPlan({ issues: [issue('a', [], { areas: ['desktop'] })] });
    assert.ok(!other.ok);
    assert.match(other.problems.join(), /areas/);
  });

  it('rejects a dependency cycle and names it', () => {
    const result = checkPlan({
      issues: [issue('a', ['c']), issue('b', ['a']), issue('c', ['b']), issue('d')],
    });
    assert.equal(result.ok, false);
    assert.ok(!result.ok);
    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0] ?? '', /cycle: a → c → b → a/);
  });

  it('rejects an issue with more than 5 likely files and says to split it', () => {
    const files = [1, 2, 3, 4, 5, 6].map((n) => `apps/web/src/f${n}.ts`);
    const result = checkPlan({ issues: [issue('big', [], { likelyFiles: files })] });
    assert.ok(!result.ok);
    assert.match(result.problems.join('\n'), /"big" touches 6 files .*split it/);
  });

  it('rejects unknown and self dependencies, and repeated keys', () => {
    const result = checkPlan({
      issues: [issue('a', ['ghost']), issue('b', ['b']), issue('a')],
    });
    assert.ok(!result.ok);
    const text = result.problems.join('\n');
    assert.match(text, /two issues have the key "a"/);
    assert.match(text, /"a" depends on "ghost", which isn't in the plan/);
    assert.match(text, /"b" depends on itself/);
  });

  it('rejects what the schema rejects', () => {
    const result = checkPlan({ issues: [issue('a', [], { risk: 'extreme', areas: [] })] });
    assert.ok(!result.ok);
    assert.ok(result.problems.length >= 2, result.problems.join('\n'));
    assert.equal(checkPlan({ issues: [] }).ok, false);
    const tv = checkPlan({ issues: [issue('a', [], { areas: ['mobile', 'tv'] })] });
    assert.ok(!tv.ok);
    assert.match(tv.problems.join(), /areas\/1: must be .* got "tv"/);
    assert.equal(checkPlan(null).ok, false);
  });
});

describe('the task-issue format', () => {
  it('round-trips through renderTaskIssue and parseTaskIssue', () => {
    const planned = /** @type {any} */ (
      issue('api', ['model', 'auth'], {
        risk: 'high',
        riskReason: 'auth: sessions and cookies',
        areas: ['api', 'shared'],
      })
    );
    const body = renderTaskIssue(
      planned,
      new Map([
        ['model', 12],
        ['auth', 14],
      ]),
    );
    assert.match(body, /^<!-- factory:task v1 key=api -->\n## Goal\n/);
    assert.equal(taskKey(body), 'api');
    assert.deepEqual(parseTaskIssue(body), {
      key: 'api',
      goal: 'The api part works.',
      acceptance: [
        { text: 'api does its job', done: false },
        { text: 'it has a test', done: false },
      ],
      verify: 'pnpm exec vitest run --passWithNoTests=false apps/web/src/api.test.ts',
      likelyFiles: ['apps/web/src/api.ts', 'apps/web/src/api.test.ts'],
      spec: 'spec/SPEC.md#api',
      dependsOn: [12, 14],
      risk: 'high',
      riskReason: 'auth: sessions and cookies',
    });
    assert.deepEqual(taskLabels(planned), [
      'factory:task',
      'factory:planned',
      'risk:high',
      'area:api',
      'area:shared',
    ]);
  });

  it('takes mobile as an area, alone or with shared', () => {
    for (const areas of [['mobile'], ['mobile', 'shared']]) {
      const planned = /** @type {any} */ (issue('app', [], { areas }));
      assert.equal(checkPlan({ issues: [planned] }).ok, true);
      assert.deepEqual(
        taskLabels(planned).filter((l) => l.startsWith('area:')),
        areas.map((a) => `area:${a}`),
      );
    }
  });

  it('refuses to render before its dependencies have numbers', () => {
    assert.throws(() => renderTaskIssue(/** @type {any} */ (issue('a', ['b'])), new Map()), /"b"/);
  });

  it('reads an issue written through the GitHub form', () => {
    const body = [
      '### Goal',
      '',
      'Users can export a screen.',
      '',
      '### Acceptance criteria',
      '',
      '- [x] the export button works',
      '- [ ] the file opens',
      '',
      '### Verify',
      '',
      '`pnpm e2e -- export.spec.ts`',
      '',
      '### Likely files',
      '',
      '_No response_',
      '',
      '### Spec',
      '',
      '_No response_',
      '',
      '### Depends on',
      '',
      'none',
      '',
      '### Risk',
      '',
      'medium',
    ].join('\r\n');
    const parsed = parseTaskIssue(body);
    assert.equal(parsed.key, undefined);
    assert.equal(parsed.goal, 'Users can export a screen.');
    assert.deepEqual(parsed.acceptance, [
      { text: 'the export button works', done: true },
      { text: 'the file opens', done: false },
    ]);
    assert.equal(parsed.verify, 'pnpm e2e -- export.spec.ts');
    assert.deepEqual(parsed.likelyFiles, []);
    assert.equal(parsed.spec, '');
    assert.deepEqual(parsed.dependsOn, []);
    assert.equal(parsed.risk, 'medium');
  });
});

describe('create-issues.mjs', () => {
  /** @type {string[]} */
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** A temp folder with a plan file, the gh stub's state, and (optionally) a ledger. */
  function setup(/** @type {unknown} */ plan, { ledger = true } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'factory-create-issues-'));
    dirs.push(root);
    writeFileSync(join(root, 'plan.json'), JSON.stringify(plan));
    /** @type {NodeJS.ProcessEnv} */
    const env = {
      ...process.env,
      FACTORY_GH_BIN: STUB,
      GH_STUB_DIR: root,
      FACTORY_DIR: join(root, '.factory'),
      FACTORY_NOW: '2026-12-16T12:00:00.000Z',
    };
    delete env.GH_STUB_FAIL_CREATE_AT;
    const node = (/** @type {string} */ script, /** @type {string[]} */ args, extraEnv = {}) =>
      spawnSync(process.execPath, [join(BIN, script), ...args], {
        cwd: root,
        env: { ...env, ...extraEnv },
        encoding: 'utf8',
      });
    if (ledger) {
      const init = node('ledger.mjs', [
        'init',
        '--product',
        'demo-app',
        '--repo',
        'tester/demo-app',
        '--platforms',
        'web,api',
      ]);
      assert.equal(init.status, 0, init.stderr);
    }
    const run = (/** @type {string[]} */ args, extraEnv = {}) =>
      node('create-issues.mjs', ['--plan', join(root, 'plan.json'), ...args], extraEnv);
    const calls = () =>
      existsSync(join(root, 'calls.log'))
        ? readFileSync(join(root, 'calls.log'), 'utf8')
            .trim()
            .split('\n')
            .map((l) => /** @type {string[]} */ (JSON.parse(l)))
        : [];
    const issues = () =>
      /** @type {{ number: number, body: string, labels: string[], title: string }[]} */ (
        JSON.parse(readFileSync(join(root, 'issues.json'), 'utf8'))
      );
    const ledgerFile = () =>
      JSON.parse(readFileSync(join(root, '.factory', 'ledger.json'), 'utf8'));
    return { root, run, calls, issues, ledgerFile };
  }

  const PLAN = {
    issues: [
      issue('ui', ['api']),
      issue('api', ['model'], { risk: 'medium', areas: ['api'] }),
      issue('model'),
    ],
  };

  it('creates the issues in dependency order, labelled, with dependencies as numbers', () => {
    const t = setup(PLAN);
    const result = t.run(['--repo', 'tester/demo-app']);
    assert.equal(result.status, 0, result.stderr);
    const out = JSON.parse(result.stdout);
    assert.equal(out.ok, true);
    assert.deepEqual(
      out.issues.map((/** @type {any} */ i) => [i.key, i.number, i.dependsOn, i.created]),
      [
        ['model', 101, [], true],
        ['api', 102, [101], true],
        ['ui', 103, [102], true],
      ],
    );
    const made = t.issues();
    assert.deepEqual(made[1]?.labels, [
      'factory:task',
      'factory:planned',
      'risk:medium',
      'area:api',
    ]);
    assert.equal(parseTaskIssue(made[2]?.body ?? '').dependsOn[0], 102);
    assert.equal(made[0]?.title, 'Build model');
    assert.match(out.table, /\| #102 \| Build api \| medium \| #101 \|/);
    assert.ok(t.calls().every((c) => c.includes('--repo')));
    assert.deepEqual(
      t.ledgerFile().issues.map((/** @type {any} */ i) => [i.number, i.state]),
      [
        [101, 'planned'],
        [102, 'planned'],
        [103, 'planned'],
      ],
    );
  });

  it('checks a plan without touching GitHub', () => {
    const t = setup(PLAN);
    const result = t.run(['--check']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, order: ['model', 'api', 'ui'] });
    assert.deepEqual(t.calls(), []);
  });

  it('creates nothing when the plan is rejected', () => {
    const t = setup({ issues: [issue('a', ['b']), issue('b', ['a'])] });
    const result = t.run([]);
    assert.equal(result.status, 1);
    assert.match(JSON.parse(result.stdout).problems[0], /cycle/);
    assert.match(result.stderr, /nothing was created/);
    assert.deepEqual(t.calls(), []);
  });

  it('stops on a failed create, then finishes on a second run without duplicates', () => {
    const t = setup(PLAN);
    const first = t.run([], { GH_STUB_FAIL_CREATE_AT: '2' });
    assert.equal(first.status, 1);
    const stopped = JSON.parse(first.stdout);
    assert.equal(stopped.ok, false);
    assert.deepEqual(
      stopped.issues.map((/** @type {any} */ i) => i.key),
      ['model'],
    );
    assert.deepEqual(stopped.remaining, ['api', 'ui']);
    assert.match(stopped.error, /HTTP 502/);

    const second = t.run([]);
    assert.equal(second.status, 0, second.stderr);
    const out = JSON.parse(second.stdout);
    assert.deepEqual(
      out.issues.map((/** @type {any} */ i) => [i.key, i.number, i.created]),
      [
        ['model', 101, false],
        ['api', 102, true],
        ['ui', 103, true],
      ],
    );
    assert.equal(t.issues().length, 3);
  });

  it('works without a ledger, and reports bad usage', () => {
    const t = setup(PLAN, { ledger: false });
    const result = t.run([]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).warnings, []);
    assert.equal(t.run(['--repo', 'not a repo']).status, 2);
    const missing = spawnSync(process.execPath, [join(BIN, 'create-issues.mjs')], {
      encoding: 'utf8',
    });
    assert.equal(missing.status, 2);
  });
});

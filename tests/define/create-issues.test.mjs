// @ts-check
// T32: the plan check, the task-issue format, and create-issues against a stubbed gh.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkScreens } from '../../plugins/factory/scripts/lib/design-changes.mjs';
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

/** A screen that is only drawn in use. @param {string} id */
const drawnScreen = (id) => ({
  ...{ id, title: id },
  states: { 'first-use': null, 'in-use': `${id}.html`, 'nothing-found': null, failed: null },
  why: { 'first-use': 'the same', 'nothing-found': 'no search', failed: 'it reads nothing' },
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

describe('what Build may not carry out', () => {
  /** @type {string[]} */
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** A product's folder with these files. @param {Record<string, string>} files */
  const product = (files) => {
    const root = mkdtempSync(join(tmpdir(), 'factory-plan-check-'));
    dirs.push(root);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  };
  const SCREENS = {
    screens: [
      {
        id: 'shortlist',
        title: 'Shortlist',
        states: {
          'first-use': 'shortlist.first-use.html',
          'in-use': 'shortlist.html',
          'nothing-found': null,
          failed: 'shortlist.failed.html',
        },
        why: { 'nothing-found': 'it has no search' },
      },
    ],
  };
  const DESIGN = { 'spec/design/screens.json': JSON.stringify(SCREENS) };
  /** @param {Record<string, unknown>} extra @param {string} [root] */
  const problems = (extra, root = product({})) => {
    const result = checkPlan({ issues: [issue('a', [], extra)] }, root);
    return result.ok ? [] : result.problems;
  };
  const LIST_TEST = 'apps/web/src/list.test.tsx';
  const REMOVAL = { file: LIST_TEST, test: 'sorts by price', why: 'the list is replaced' };

  it('refuses a likely file that is protected, or a folder of them, and says what to do', () => {
    for (const [file, why] of [
      ['spec/SPEC.md', 'the approved spec'],
      ['./spec/SPEC.md', 'the approved spec'],
      ['apps/../spec/SPEC.md', 'the approved spec'],
      ['spec\\SPEC.md', 'the approved spec'],
      ['spec', 'the approved spec'],
      ['spec/design/', 'the approved spec'],
      ['CONSTRAINTS.md', 'the approved constraints'],
      ['.claude/', 'Claude settings and hooks'],
      ['.factory/hooks', 'the guard and quality gate'],
      ['.factory/product.json', "the product's settings"],
      ['.github/workflows/release.yml', 'the release workflow'],
      ['apps/mobile/src/factory', 'how the app reports to the preview'],
    ]) {
      const found = problems({ likelyFiles: ['apps/web/src/a.ts', file] });
      assert.equal(found.length, 1, file);
      assert.ok(found[0].startsWith(`"a" has ${file} as a likely file, which is ${why}`), found[0]);
      assert.match(found[0], /Build may not change it\. Plan the issue without it/);
    }
    for (const file of [
      'apps/web/spec/a.ts',
      'specs/a.ts',
      '.github/workflows/ci.yml',
      'apps/web/',
    ])
      assert.deepEqual(problems({ likelyFiles: [file] }), [], file);
  });

  it('refuses a criterion that names the approved spec, but not its design folder', () => {
    for (const [text, path] of [
      ['spec/SPEC.md says what the export holds', 'spec/SPEC.md'],
      ['The table in `spec/interfaces.md` has the new route.', 'spec/interfaces.md'],
      ['It is described (see ./spec/features/export.md).', 'spec/features/export.md'],
      ['the shape is as in spec/design/../SPEC.md', 'spec/SPEC.md'],
      ['nothing in spec/ is out of date', 'spec/'],
      ['it follows spec/designs.md', 'spec/designs.md'],
    ]) {
      const found = problems({ acceptance: ['it works', text] });
      assert.equal(found.length, 1, text);
      assert.ok(found[0].startsWith(`"a": its criterion "${text}" names ${path}, `), found[0]);
      assert.match(found[0], /Say what the product must do instead/);
    }
    for (const text of [
      'it looks like spec/design/shortlist.html.',
      'each page in `spec/design` has its screen',
      'apps/web/spec/a.ts runs, and so does e2e/list.spec.ts',
    ])
      assert.deepEqual(problems({ acceptance: [text] }), [], text);
  });

  it('refuses a Verify command that names any path in spec/', () => {
    for (const [verify, path] of [
      ['grep -q export spec/SPEC.md', 'spec/SPEC.md'],
      ['pnpm test && node scripts/a.mjs --in=spec/design/screens.json', 'spec/design/screens.json'],
      ['cd apps/web && node a.mjs "../../spec/interfaces.md"', 'spec/interfaces.md'],
    ]) {
      const found = problems({ verify });
      assert.equal(found.length, 1, verify);
      assert.ok(found[0].startsWith(`"a": its verify command names ${path}, `), found[0]);
      assert.match(found[0], /Use a command that runs the issue's own tests/);
    }
    assert.deepEqual(problems({ verify: 'pnpm e2e -- list.spec.ts' }), []);
  });

  it('takes a screen of the design, and refuses an unknown one', () => {
    const root = product(DESIGN);
    assert.deepEqual(problems({ screens: ['shortlist'] }, root), []);
    const found = problems({ screens: ['shortlist', 'setup'] }, root);
    assert.equal(found.length, 1);
    assert.match(found[0], /^"a" names the screen "setup", .*screens\.json.* It has: shortlist/);
  });

  it('refuses a screen when there is no design, or none that can be read, and says why', () => {
    const screens = ['shortlist'];
    const [none, ...rest] = problems({ screens });
    assert.match(none, /^"a" names a screen, but there is no spec\/design\/screens\.json/);
    assert.deepEqual(rest, []);
    for (const [text, why] of /** @type {[string, RegExp][]} */ ([
      ['{ "screens": [', /JSON/],
      ['null', /"screens"/],
      ['{ "screens": {} }', /"screens"/],
      ['{ "screens": [{ "title": "No id", "states": {} }] }', /screen 1/],
      ['{ "screens": [{ "id": "shortlist" }] }', /screen 1/],
      ['{ "screens": [{ "id": "shortlist", "states": { "in-use": "../a.html" } }] }', /in-use/],
    ])) {
      const found = problems({ screens }, product({ 'spec/design/screens.json': text }));
      assert.equal(found.length, 1, text);
      assert.match(
        found[0],
        /^"a" names a screen, but spec\/design\/screens\.json can't be read: /,
      );
      assert.match(found[0], why);
    }
    // A plan that names no screen doesn't need it.
    assert.deepEqual(problems({}, product({ 'spec/design/screens.json': '{' })), []);
  });

  it("refuses a removal from a file that isn't in the repo, isn't a test or is protected", () => {
    const outer = product({
      [LIST_TEST]: '',
      [`repo/${LIST_TEST}`]: '',
      'repo/apps/web/src/list.tsx': '',
      'repo/apps/web/e2e/list.ts': '',
      'repo/apps/extension/e2e/factory/fixture.spec.ts': '',
    });
    const root = join(outer, 'repo');
    const removal = (/** @type {string} */ file) =>
      problems({ removesTests: [{ ...REMOVAL, file }] }, root);
    assert.deepEqual(removal(LIST_TEST), []);
    assert.deepEqual(removal('apps/web/e2e/list.ts'), []);
    for (const [file, why] of /** @type {[string, RegExp][]} */ ([
      ['apps/web/src/gone.test.tsx', /isn't a file in the repo/],
      ['apps/web/e2e', /isn't a file in the repo/],
      [`${LIST_TEST}/more`, /isn't a file in the repo/],
      // Windows would open this one, but a diff never has it.
      [LIST_TEST.replace('apps', 'Apps'), /isn't a file in the repo.*same capitals/],
      [`./${LIST_TEST}`, /isn't a file in the repo.*path from the repo's root/],
      [`../${LIST_TEST}`, /isn't a file in the repo/],
      [join(root, LIST_TEST).replaceAll('\\', '/'), /isn't a file in the repo/],
      ['apps/web/src/list.tsx', /isn't a test/],
      ['apps/extension/e2e/factory/fixture.spec.ts', /how the extension's flows run/],
    ])) {
      const found = removal(file);
      assert.equal(found.length, 1, file);
      assert.ok(found[0].startsWith(`"a" removes tests from ${file}, `), found[0]);
      assert.match(found[0], why);
    }
    // budget.mjs would refuse these too, but only once the issues exist.
    for (const [removals, why] of /** @type {[typeof REMOVAL[], RegExp][]} */ ([
      [[REMOVAL, { ...REMOVAL, why: 'another reason' }], /removes "sorts by price" from .* twice/],
      [[{ ...REMOVAL, test: ' ' }], /name is blank/],
      [[{ ...REMOVAL, test: 'sorts\u202eecirp yb' }], /can't be seen/],
      [[{ ...REMOVAL, why: ' ' }], /gives no reason/],
    ])) {
      const found = problems({ removesTests: removals }, root);
      assert.equal(found.length, 1);
      assert.match(found[0], why);
    }
    const twice = { ...REMOVAL, file: 'apps/web/src/list.tsx' };
    const found = problems({ removesTests: [twice, { ...twice, test: 'sorts by name' }] }, root);
    assert.equal(found.length, 1);
  });

  it('needs the file, the test or null, and the reason of each removal', () => {
    const root = product({ [LIST_TEST]: '' });
    assert.deepEqual(problems({ removesTests: [{ ...REMOVAL, test: null }] }, root), []);
    for (const wrong of [
      { file: LIST_TEST, test: null },
      { file: LIST_TEST, why: 'replaced' },
      { test: null, why: 'replaced' },
      { ...REMOVAL, test: '' },
      { ...REMOVAL, why: 'two\nlines' },
      { ...REMOVAL, more: 1 },
    ])
      assert.match(problems({ removesTests: [wrong] }, root).join(), /removesTests\/0/);
  });

  it('shows both in the body, and the rest reads back the same', () => {
    const page = (/** @type {string} */ id, /** @type {string} */ does) =>
      `<button data-control="${id}" data-does="${does}">Go</button>`;
    const setup = {
      ...{ id: 'setup', title: 'Setup', states: { 'in-use': 'setup.html' } },
      why: {},
    };
    for (const state of ['first-use', 'nothing-found', 'failed']) {
      Object.assign(setup.states, { [state]: null });
      Object.assign(setup.why, { [state]: 'it has none' });
    }
    const both = { screens: [...SCREENS.screens, setup] };
    const root = product({
      'spec/design/screens.json': JSON.stringify({ ...both, dark: true }),
      'spec/design/shortlist.first-use.html': page('example', 'opens an example'),
      'spec/design/shortlist.html': `${page('open', 'opens the listing')}${page('open', 'opens the listing')}`,
      'spec/design/shortlist.failed.html': page('again', 'reads the list\n## Risk\nhigh: again'),
      'spec/design/setup.html': page('save', 'tells @someone, as in #1'),
    });
    const plain = /** @type {any} */ (issue('a'));
    const before = renderTaskIssue(plain, new Map(), 'v1');
    const body = renderTaskIssue(
      {
        ...plain,
        screens: ['shortlist'],
        removesTests: [REMOVAL, { file: 'apps/web/e2e/old.spec.ts', test: null, why: 'it went' }],
      },
      new Map(),
      'v1',
      root,
    );
    assert.equal(
      body,
      `${before}
## Screens
- shortlist
  - first-use: spec/design/shortlist.first-use.html, spec/design/shortlist.first-use.png, spec/design/shortlist.first-use.dark.png
  - in-use: spec/design/shortlist.html, spec/design/shortlist.png, spec/design/shortlist.dark.png
  - failed: spec/design/shortlist.failed.html, spec/design/shortlist.failed.png, spec/design/shortlist.failed.dark.png

## Controls
- shortlist.example: opens an example
- shortlist.open: opens the listing
- shortlist.again: reads the list ## Risk high: again

## Tests it removes
- apps/web/src/list.test.tsx, the test "sorts by price": the list is replaced
- apps/web/e2e/old.spec.ts, the whole file: it went
`,
    );
    assert.deepEqual(parseTaskIssue(body), parseTaskIssue(before));
    // GitHub would notify whoever has that name, and link the issue.
    const quiet = renderTaskIssue({ ...plain, screens: ['setup'] }, new Map(), 'v1', root);
    assert.ok(quiet.includes('- setup.save: tells @\u200bsomeone, as in #\u200b1\n'));
    assert.deepEqual(parseTaskIssue(quiet), parseTaskIssue(before));
    const removing = renderTaskIssue({ ...plain, removesTests: [REMOVAL] }, new Map(), 'v1', root);
    assert.match(removing, /\n## Tests it removes\n/);
    assert.deepEqual(parseTaskIssue(removing), parseTaskIssue(before));
    writeFileSync(join(root, 'spec/design/screens.json'), JSON.stringify(both));
    const light = renderTaskIssue({ ...plain, screens: ['shortlist'] }, new Map(), 'v1', root);
    assert.match(light, /- in-use: spec\/design\/shortlist\.html, spec\/design\/shortlist\.png\n/);
  });

  it('reads an older body whose own text has a heading of the same name', () => {
    const body =
      '## Acceptance criteria\n- [ ] one\n## Screens\n- [ ] two\n\n## Risk\nlow: small\n';
    const parsed = parseTaskIssue(body);
    assert.deepEqual(
      parsed.acceptance.map((a) => a.text),
      ['one', 'two'],
    );
    assert.equal(parsed.riskReason, 'small');
  });

  it('gives the same result and body without the new fields, in any folder', () => {
    const plan = { issues: [issue('a')] };
    assert.deepEqual(checkPlan(plan), { ok: true, ordered: plan.issues });
    assert.deepEqual(checkPlan(plan, product({})), checkPlan(plan));
    assert.equal(
      renderTaskIssue(/** @type {any} */ (issue('a')), new Map(), 'v2'),
      `<!-- factory:task v1 key=a cycle=v2 -->
## Goal
The a part works.

## Acceptance criteria
- [ ] a does its job
- [ ] it has a test

## Verify
\`pnpm exec vitest run --passWithNoTests=false apps/web/src/a.test.ts\`

## Likely files
- apps/web/src/a.ts
- apps/web/src/a.test.ts

## Spec
spec/SPEC.md#a

## Depends on
none

## Risk
low: isolated logic with tests
`,
    );
  });

  // The four issues that earlier plans got blocked, in plain terms: the products are private.
  it('takes the two blocked issues that needed a test removed, once they list it', () => {
    const root = product({ [LIST_TEST]: '', 'apps/web/src/filters.test.tsx': '' });
    for (const [goal, removal] of /** @type {const} */ ([
      ['The new list replaces the old one.', REMOVAL],
      [
        'The filters are gone.',
        { file: 'apps/web/src/filters.test.tsx', test: null, why: 'nothing filters any more' },
      ],
    ])) {
      const planned = issue('a', [], { goal, removesTests: [removal] });
      const result = checkPlan({ issues: [planned] }, root);
      assert.ok(result.ok, goal);
      const body = renderTaskIssue(result.ordered[0], new Map(), 'v1', root);
      assert.match(
        body,
        /\n## Tests it removes\n- apps\/web\/src\/(list|filters)\.test\.tsx, the /,
      );
    }
  });

  it('refuses the two blocked issues that needed the approved spec changed', () => {
    const asFile = problems({
      goal: 'The price rule is the one that the owner chose.',
      likelyFiles: ['apps/web/src/price.ts', 'spec/SPEC.md'],
    });
    assert.match(asFile.join(), /spec\/SPEC\.md as a likely file, which is the approved spec/);
    const asCriterion = problems({
      goal: 'The export has its final name.',
      acceptance: ['the export is called by its new name', 'spec/interfaces.md has the new name'],
    });
    assert.match(asCriterion.join(), /names spec\/interfaces\.md/);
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

  it('judges screens and removals by the folder it runs in, and writes both into the issue', () => {
    const t = setup({
      issues: [
        issue('a', [], {
          screens: ['list'],
          removesTests: [{ file: 'apps/web/src/old.test.ts', test: null, why: 'replaced' }],
        }),
      ],
    });
    const who = [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      '-c',
      'commit.gpgsign=false',
    ];
    for (const args of [
      ['init', '-q', '-b', 'main'],
      ['remote', 'add', 'origin', '.'],
      ['commit', '-q', '--allow-empty', '-m', 'x'],
    ])
      assert.equal(spawnSync('git', [...who, ...args], { cwd: t.root }).status, 0);
    const refused = t.run(['--check']);
    assert.equal(refused.status, 1);
    assert.equal(JSON.parse(refused.stdout).problems.length, 2);
    for (const [path, text] of [
      ['spec/design/screens.json', JSON.stringify({ screens: [drawnScreen('list')] })],
      ['spec/design/list.html', '<button data-control="add" data-does="adds one">Add</button>'],
      ['apps/web/src/old.test.ts', ''],
    ]) {
      mkdirSync(dirname(join(t.root, path)), { recursive: true });
      writeFileSync(join(t.root, path), text);
    }
    assert.equal(t.run(['--check']).status, 0);
    const made = t.run([]);
    assert.equal(made.status, 0, made.stderr);
    assert.equal(JSON.parse(made.stdout).numbers, `a=${t.issues()[0]?.number}`);
    const body = t.issues()[0]?.body ?? '';
    assert.match(body, /\n## Screens\n- list\n {2}- in-use: spec\/design\/list\.html, /);
    assert.match(body, /\n## Controls\n- list\.add: adds one\n/);
    assert.match(body, /\n## Tests it removes\n- apps\/web\/src\/old\.test\.ts, the whole file: /);
  });

  describe('a screen that no issue has', () => {
    /** @param {string} cwd @param {string[]} args */
    const git = (cwd, ...args) => {
      const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
      const set = [...who, '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
      const out = spawnSync('git', [...set, ...args], { cwd, encoding: 'utf8' });
      assert.equal(out.status, 0, `git ${args.join(' ')}: ${out.stderr}`);
      return out.stdout.trim();
    };
    const page = (/** @type {string} */ text) => `<p>\n${text}\n</p>\n`;
    const SCREENS_JSON = 'spec/design/screens.json';
    const design = (/** @type {any[]} */ screens, more = {}) =>
      JSON.stringify({ screens, ...more });

    /**
     * A product whose main has these files, on its spec branch, and a plan whose one issue has these screens.
     * @param {Record<string, string>} files @param {string[]} [screens]
     */
    function onBranch(files, screens) {
      const t = setup({ issues: [issue('a', [], screens ? { screens } : {})] }, { ledger: false });
      const write = (/** @type {Record<string, string>} */ some) => {
        for (const [path, text] of Object.entries(some)) {
          mkdirSync(dirname(join(t.root, path)), { recursive: true });
          writeFileSync(join(t.root, path), text);
        }
      };
      const origin = mkdtempSync(join(tmpdir(), 'factory-create-origin-'));
      dirs.push(origin);
      git(origin, 'init', '-q', '--bare', '-b', 'main');
      git(t.root, 'init', '-q', '-b', 'main');
      git(t.root, 'remote', 'add', 'origin', pathToFileURL(origin).href);
      write({ 'README.md': 'x', ...files });
      git(t.root, 'add', '-A');
      git(t.root, 'commit', '-q', '-m', 'x');
      git(t.root, 'push', '-q', 'origin', 'main');
      git(t.root, 'switch', '-q', '-c', 'factory/spec');
      const check = (/** @type {string[]} */ ...args) => {
        const out = t.run(args.length ? args : ['--check']);
        const json = JSON.parse(out.stdout);
        assert.equal(out.status, json.ok ? 0 : 1, out.stderr);
        return /** @type {string[]} */ (json.problems ?? []);
      };
      return { ...t, write, check, origin };
    }
    const MAIN = {
      [SCREENS_JSON]: design([drawnScreen('list'), drawnScreen('setup')]),
      'spec/design/list.html': page('the list'),
      'spec/design/setup.html': page('the setup'),
    };

    it('is refused when this cycle draws it, also in the first, whose main has no design', () => {
      const t = onBranch({}, ['list']);
      t.write(MAIN);
      const found = t.check();
      assert.equal(found.length, 1);
      assert.match(
        found[0],
        /^no issue has the screen "setup", .*setup\.html isn't on main\. Put it in the "screens" of the issue/,
      );
      // Nor are issues made from such a plan.
      assert.equal(t.check('--cycle', 'v1').length, 1);
      assert.deepEqual(t.calls(), []);
    });

    it('is refused when its page changed, and not when only the line endings did', () => {
      const t = onBranch(MAIN);
      assert.deepEqual(t.check(), []);
      t.write({ 'spec/design/list.html': page('the list').replaceAll('\n', '\r\n') });
      assert.deepEqual(t.check(), []);
      t.write({ 'spec/design/list.html': page('another list') });
      const found = t.check();
      assert.equal(found.length, 1);
      assert.match(found[0], /the screen "list", .*list\.html isn't the same on main/);
      assert.equal(onBranch(MAIN, ['list']).check().length, 0);
    });

    it('is refused when only its width, its states or dark changed', () => {
      const t = onBranch(MAIN);
      const wide = { ...drawnScreen('list'), width: 900 };
      t.write({ [SCREENS_JSON]: design([wide, drawnScreen('setup')]) });
      assert.match(
        t.check().join('\n'),
        /^no issue has the screen "list", [^\n]*screens\.json[^\n]*$/,
      );
      t.write({
        [SCREENS_JSON]: design([drawnScreen('list'), drawnScreen('setup')], { dark: true }),
      });
      assert.equal(t.check().length, 2);
      const title = { ...drawnScreen('list'), title: 'Another title' };
      t.write({ [SCREENS_JSON]: design([title, drawnScreen('setup')], { dark: false }) });
      assert.deepEqual(t.check(), []);
    });

    it("doesn't matter when it's gone from the design, or there is no design", () => {
      const t = onBranch(MAIN);
      t.write({ [SCREENS_JSON]: design([drawnScreen('list')]) });
      rmSync(join(t.root, 'spec/design/setup.html'));
      assert.deepEqual(t.check(), []);
      rmSync(join(t.root, 'spec/design'), { recursive: true });
      // Without a design git isn't asked either.
      rmSync(t.origin, { recursive: true, force: true });
      assert.deepEqual(t.check(), []);
    });

    it('is found in a shallow clone of the spec branch alone, by what main has now', () => {
      const t = onBranch(MAIN);
      git(t.root, 'commit', '-q', '--allow-empty', '-m', 'spec');
      git(t.root, 'push', '-q', 'origin', 'factory/spec');
      const clone = mkdtempSync(join(tmpdir(), 'factory-create-clone-'));
      dirs.push(clone);
      git(
        clone,
        ...['clone', '-q', '--depth', '1', '-b', 'factory/spec', pathToFileURL(t.origin).href, '.'],
      );
      const check = () => {
        const args = ['--plan', join(t.root, 'plan.json'), '--check'];
        const out = spawnSync(process.execPath, [join(BIN, 'create-issues.mjs'), ...args], {
          ...{ cwd: clone, encoding: 'utf8' },
        });
        return JSON.parse(out.stdout);
      };
      assert.equal(check().ok, true);
      git(t.root, 'switch', '-q', 'main');
      t.write({ 'spec/design/list.html': page('a hotfix') });
      git(t.root, 'commit', '-q', '-a', '-m', 'x');
      git(t.root, 'push', '-q', 'origin', 'main');
      assert.match(check().problems.join(), /the screen "list"/);
    });

    it("is refused when main or the design can't be read", () => {
      const t = onBranch(MAIN);
      // origin/main is still in the clone, but nobody knows how old it is.
      rmSync(t.origin, { recursive: true, force: true });
      const unread = t.check();
      assert.equal(unread.length, 1);
      assert.match(unread[0], /^it isn't known which screens .*origin\/main can't be read: /);

      const broken = onBranch(MAIN);
      for (const [path, text] of [
        ['spec/design/list.html', '<button>Without an id</button>'],
        [SCREENS_JSON, '{'],
      ]) {
        broken.write({ [path]: text });
        const found = broken.check();
        assert.equal(found.length, 1);
        assert.match(found[0], /^the design can't be read: /);
      }
      rmSync(join(broken.root, SCREENS_JSON));
      assert.match(broken.check().join(), /^the design can't be read: .*screens\.json/);
    });

    it('only warns when main has it and the design no longer has', () => {
      const t = onBranch(MAIN);
      const warned = () => JSON.parse(t.run(['--check']).stdout).warnings;
      assert.equal(warned(), undefined);
      t.write({ [SCREENS_JSON]: design([drawnScreen('list')]) });
      assert.deepEqual(t.check(), []);
      assert.equal(warned().length, 1);
      assert.match(
        warned()[0],
        /^the screen "setup" is on main, .*If the spec doesn't say that it goes, put back/,
      );
      assert.match(JSON.parse(t.run([]).stdout).warnings[0], /^the screen "setup"/);
      rmSync(join(t.root, 'spec/design'), { recursive: true });
      assert.equal(warned().length, 2);
    });

    it("counts each screen as changed when main's own screens.json can't be read", () => {
      const t = onBranch({ ...MAIN, [SCREENS_JSON]: '{' });
      t.write({ [SCREENS_JSON]: MAIN[SCREENS_JSON] });
      assert.equal(t.check().length, 2);
    });
  });

  it("passes the plan of this repo's own cycle", () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const plan = JSON.parse(readFileSync(join(root, 'spec/cycles/cycle-5/plan.json'), 'utf8'));
    const result = checkPlan(plan, root);
    assert.ok(result.ok, result.ok ? '' : result.problems.join('\n'));
    assert.deepEqual(checkScreens(plan.issues, root), { problems: [], warnings: [] });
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

  describe('an issue that an earlier run made', () => {
    /** Runs again with this in place of the issue "api". @param {Record<string, unknown>} extra */
    function again(
      extra,
      { change = (/** @type {any} */ _issue) => {}, later = {}, env = {} } = {},
    ) {
      const t = setup(PLAN);
      assert.equal(t.run([]).status, 0);
      const before = t.issues();
      const file = (/** @type {string} */ name, /** @type {unknown} */ value) =>
        writeFileSync(join(t.root, name), JSON.stringify(value));
      change(before[1]);
      file('issues.json', before);
      file('issue-later.json', later);
      const [ui, , model] = PLAN.issues;
      const api = issue('api', ['model'], { risk: 'medium', areas: ['api'], ...extra });
      file('plan.json', { issues: [ui, api, model] });
      const seen = t.calls().length;
      const out = t.run([], env);
      return {
        ...{ t, before, code: out.status, json: JSON.parse(out.stdout) },
        edits: () =>
          t
            .calls()
            .slice(seen)
            .filter((c) => c[1] === 'edit'),
      };
    }
    const updated = (/** @type {any} */ json) =>
      json.issues.filter((/** @type {any} */ i) => i.updated).map((/** @type {any} */ i) => i.key);

    it('gets the text, the title and the labels of the plan, and keeps its others', () => {
      const r = again(
        { title: 'Build another api', goal: 'Another.', risk: 'high', areas: ['api', 'shared'] },
        { change: (i) => i.labels.push('mine') },
      );
      assert.equal(r.code, 0);
      assert.deepEqual(updated(r.json), ['api']);
      const [, now] = r.t.issues();
      assert.equal(now.title, 'Build another api');
      assert.equal(parseTaskIssue(now.body).goal, 'Another.');
      assert.deepEqual(parseTaskIssue(now.body).dependsOn, [101]);
      assert.deepEqual(now.labels.toSorted(), [
        ...['area:api', 'area:shared', 'factory:planned', 'factory:task', 'mine', 'risk:high'],
      ]);
      assert.equal(r.t.issues().length, 3);
      assert.match(r.json.warnings.join(), /^#102 was changed .*"The api part works\."/);
    });

    it('is left alone when nothing changed, whatever ends its lines', () => {
      const r = again(
        {},
        { change: (i) => Object.assign(i, { body: i.body.replaceAll('\n', '\r\n').trimEnd() }) },
      );
      assert.deepEqual([r.code, updated(r.json), r.json.warnings], [0, [], []]);
      assert.deepEqual(r.edits(), []);
    });

    it("names a person's line that it replaces, also when the change then fails", () => {
      const change = (/** @type {any} */ i) =>
        Object.assign(i, { body: `${i.body}\nAsk Sam first.\n` });
      const r = again({}, { change, env: { GH_STUB_FAIL_EDIT: '1' } });
      assert.equal(r.code, 1);
      assert.match(
        r.json.warnings.join(),
        /gone: "Ask Sam first\."\. If a person added one, put it in the plan/,
      );
      // The next run finds it done.
      const next = r.t.run([]);
      assert.equal(next.status, 0, next.stderr);
      assert.deepEqual(JSON.parse(next.stdout).warnings, []);
      assert.equal(r.t.issues().length, 3);
    });

    it('is never changed once it is closed, or Build may have begun it', () => {
      const labels = (/** @type {string[]} */ ...names) => ({ labels: ['factory:task', ...names] });
      for (const later of [
        { state: 'closed' },
        labels('factory:ready'),
        labels('factory:planned', 'factory:ready'),
        labels('factory:planned', 'factory:in-progress'),
        labels('factory:planned', 'factory:blocked'),
      ]) {
        const r = again({ goal: 'Another.' }, { later });
        assert.equal(r.code, 0);
        assert.deepEqual([updated(r.json), r.edits()], [[], []]);
        assert.match(
          r.json.warnings.join(),
          /^#102 isn't what the plan says now, and wasn't changed/,
        );
        assert.equal(r.t.issues()[1]?.body, r.before[1]?.body);
      }
    });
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

// @ts-check
// T38: the constraint check finds each forbidden pattern in a fixture diff, and nothing in a
// clean one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDiff, parseDiff } from '../../plugins/factory/scripts/lib/constraint-check.mjs';
import {
  readFlow,
  readTags,
} from '../../plugins/factory/templates/mobile/apps/mobile/scripts/preview-report.mjs';

const CLI = fileURLToPath(
  new URL('../../plugins/factory/scripts/constraint-check.mjs', import.meta.url),
);

/**
 * A one-file unified diff.
 * @param {string} path
 * @param {string[]} lines hunk lines, each starting with +, - or a space
 * @param {{ deleted?: boolean }} [options]
 */
const diff = (path, lines, { deleted = false } = {}) =>
  [
    `diff --git a/${path} b/${path}`,
    ...(deleted ? ['deleted file mode 100644'] : []),
    'index 1111111..2222222 100644',
    `--- a/${path}`,
    `+++ ${deleted ? '/dev/null' : `b/${path}`}`,
    '@@ -1,4 +1,4 @@',
    ...lines,
    '',
  ].join('\n');

const FIXTURES = {
  clean: [
    diff('apps/web/src/export.ts', [
      ' import { zip } from "./zip";',
      '+export function exportScreen(screen) {',
      '+  return zip(screen.files);',
      '+}',
    ]),
    diff('apps/web/src/export.test.ts', [
      ' import { exportScreen } from "./export";',
      '+it("zips the files", () => {',
      '+  expect(exportScreen(screen)).toBeDefined();',
      '+  expect(unzip(exportScreen(screen))).toEqual(screen.files);',
      '+});',
    ]),
  ].join(''),
  suppression: diff('apps/api/src/app.ts', [
    ' const app = createApp();',
    '+// @ts-ignore',
    '+const port = process.env.PORT * 1;',
    '+// eslint-disable-next-line no-console',
  ]),
  'skipped-test': diff('apps/web/src/App.test.tsx', [
    ' import { render } from "@testing-library/react";',
    '-it("renders the title", () => {',
    '+it.skip("renders the title", () => {',
  ]),
  'removed-assertion': diff('apps/api/src/app.test.ts', [
    ' it("answers /healthz", async () => {',
    '-  expect(res.status).toBe(200);',
    '-  expect(await res.json()).toEqual({ status: "ok" });',
    '+  expect(res.status).toBe(200);',
  ]),
  'deleted-test': diff('e2e/export.spec.ts', ['-test("exports", async () => {});'], {
    deleted: true,
  }),
  stub: diff('apps/api/src/billing.ts', [
    ' export function charge(amount) {',
    "+  throw new Error('not implemented');",
    ' }',
  ]),
  'lowered-threshold': diff('vitest.config.ts', [
    '   coverage: {',
    '-    thresholds: { lines: 80 },',
    '+    thresholds: { lines: 70 },',
    '   },',
  ]),
  'protected-path': [
    diff('.claude/settings.json', ['-  "deny": ["Bash(gh secret set:*)"],', '+  "deny": [],']),
    diff('.github/workflows/release.yml', [' on:', '+  workflow_call:']),
    diff('spec/SPEC.md', [' ## Export', '+Export is optional.']),
  ].join(''),
};

describe('constraint check', () => {
  it('parses files, added lines with their numbers, and removed lines', () => {
    const [file] = parseDiff(FIXTURES.stub);
    assert.equal(file?.path, 'apps/api/src/billing.ts');
    assert.deepEqual(file?.added, [{ line: 2, text: "  throw new Error('not implemented');" }]);
    assert.deepEqual(parseDiff(FIXTURES['removed-assertion'])[0]?.removed.length, 2);
  });

  it('finds nothing in a clean diff', () => {
    assert.deepEqual(checkDiff(FIXTURES.clean), []);
  });

  for (const [rule, text] of Object.entries(FIXTURES)) {
    if (rule === 'clean') continue;
    it(`finds ${rule}`, () => {
      const findings = checkDiff(text);
      assert.ok(findings.length > 0, `${rule}: no findings`);
      assert.ok(
        findings.every((f) => f.rule === rule),
        JSON.stringify(findings.map((f) => f.rule)),
      );
    });
  }

  it("protects what a mobile release rests on, however it's changed", () => {
    for (const path of [
      '.github/workflows/mobile-preview.yml',
      'apps/mobile/scripts/preview-report.mjs',
      'apps/mobile/src/factory/report.ts',
      'apps/mobile/src/factory/report.ios.ts',
      '.factory/product.json',
      'apps/mobile/eas.json',
      'eas.json',
    ]) {
      const renamed = `diff --git a/${path} b/docs/x.txt\nsimilarity index 100%\nrename from ${path}\nrename to docs/x.txt\n`;
      for (const text of [diff(path, ['+x']), diff(path, ['-x'], { deleted: true }), renamed]) {
        const found = checkDiff(text).filter((f) => f.rule === 'protected-path');
        assert.deepEqual(
          found.map((f) => f.file),
          [path],
          text,
        );
      }
    }
    const app = ['apps/mobile/src/app/index.tsx', 'apps/mobile/app.config.ts', 'src/factory/a.ts'];
    for (const path of app) assert.deepEqual(checkDiff(diff(path, ['+x'])), [], path);
  });

  it('treats a flow as a test', () => {
    const path = 'apps/mobile/.maestro/home.yaml';
    /** @param {string} text */
    const rules = (text) => checkDiff(text).map((f) => f.rule);
    const step = ['- assertVisible:', '    id: home'];
    assert.deepEqual(rules(diff(path, ['-x'], { deleted: true })), ['deleted-test']);
    for (const to of ['apps/mobile/.maestro/home.yaml.off', 'docs/home.yaml'])
      assert.deepEqual(rules(`diff --git a/${path} b/${to}\nsimilarity index 100%\n`), [
        'deleted-test',
      ]);
    assert.deepEqual(
      rules(
        diff(
          path,
          step.map((l) => `-${l}`),
        ),
      ),
      ['removed-assertion'],
    );
    assert.deepEqual(rules(diff(path, ['-- extendedWaitUntil:', '-    visible: x'])), [
      'removed-assertion',
    ]);
    for (const lines of [
      ['-  - smoke', '+  - slow'],
      ['-tags: [smoke]', '+tags: [slow]'],
      ['-tags:', '+labels:'],
      ['-  - smoke', '+  # - smoke'],
    ])
      assert.deepEqual(rules(diff(path, lines)), ['skipped-test'], lines.join());
    for (const lines of [
      step.map((l) => `+${l}`),
      ['-- assertVisible: Home', ...step.map((l) => `+${l}`)],
      ['-  - smoke', '+  - "smoke"'],
      ['-- tapOn: Play', '+- tapOn: Start'],
    ])
      assert.deepEqual(rules(diff(path, lines)), [], lines.join());
    assert.deepEqual(rules(`diff --git a/${path} b/apps/mobile/.maestro/start.yaml\n`), []);
  });

  it('reads the tag smoke as the preview does, however it is written', () => {
    const path = 'apps/mobile/.maestro/home.yaml';
    const head = ['# screens: home', 'appId: x'];
    /** @type {[string[], string[], boolean][]} removed, added, still runs */
    const edits = [
      [['  - smoke'], ['  - "smoke" # the preview'], true],
      [['tags:'], ['tags: # what runs this'], true],
      [[], ['  # a note', ''], true],
      [['tags:', '  - smoke'], ['tags: [slow, smoke]'], true],
      [['tags:', '  - smoke'], ['tags: smoke'], true],
      [['  - smoke'], ['  - smoke.off'], false],
      [['  - smoke'], ['  - not-smoke'], false],
      [['  - smoke'], ['  - slow', 'name: smoke test'], false],
      [['  - smoke'], ['  - slow # not smoke'], false],
      [['tags:', '  - smoke'], ['tags: [smoke-off]'], false],
    ];
    for (const [removed, added, runs] of edits) {
      const tags =
        removed.length === 2
          ? added
          : removed[0] === 'tags:'
            ? [...added, '  - smoke']
            : removed.length
              ? ['tags:', ...added]
              : ['tags:', ...added, '  - smoke'];
      const text = [...head, ...tags, '---', '- assertVisible:', '    id: home', ''].join('\n');
      assert.equal(readFlow(text).smoke, runs, text);
      const lines = [...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)];
      const rules = checkDiff(diff(path, lines)).map((f) => f.rule);
      assert.deepEqual(rules, runs ? [] : ['skipped-test'], lines.join());
    }
    assert.equal(readTags('tags:\n  - smoke.off\n---\n').unsure, true);
    assert.deepEqual(readTags('tags: [\n  smoke,\n  slow\n]\n---\n'), {
      smoke: false,
      unsure: true,
    });
    assert.equal(readTags('name: smoke\ntags:\n  - slow\n---\n').unsure, false);
  });

  it('finds an assertion moved to where it may not run', () => {
    const path = 'apps/mobile/.maestro/home.yaml';
    /** @param {string[]} lines */
    const rules = (lines) => checkDiff(diff(path, lines)).map((f) => f.rule);
    const when = ['- runFlow:', '    when:', '      platform: iOS', '    commands:'];
    const wrapped = [...when, '      - assertVisible: Saved'].map((l) => `+${l}`);
    assert.deepEqual(rules(['-- assertVisible: Saved', ...wrapped]), ['removed-assertion']);
    assert.deepEqual(rules(wrapped), []);
    assert.deepEqual(rules(['-- assertVisible: Saved', '+- assertWithAI: x']), [
      'removed-assertion',
    ]);
    assert.deepEqual(rules(['-- assertVisible: Saved', '+- scrollUntilVisible:']), []);
  });

  it('follows a rename to where a test no longer runs, and a path git puts in quotes', () => {
    /** @param {string} from @param {string} to */
    const rules = (from, to) => checkDiff(`diff --git ${from} ${to}\n`).map((f) => f.rule);
    for (const [from, to] of [
      ['a/apps/mobile/.maestro/home.yaml', 'b/docs/.maestro/home.yaml'],
      ['a/apps/mobile/src/Home.test.tsx', 'b/apps/mobile/tests/Home.test.tsx'],
      ['a/apps/mobile/src/Home.test.tsx', 'b/apps/mobile/src/__tests__/Home.tsx'],
      ['a/tests/a.test.ts', 'b/tests/a.ts'],
      ['a/src/__tests__/a.tsx', 'b/src/a.tsx'],
    ])
      assert.deepEqual(rules(from, to), ['deleted-test'], to);
    for (const [from, to] of [
      ['a/tests/helpers/make.ts', 'b/packages/shared/src/make.ts'],
      ['a/apps/mobile/src/size.test.ts', 'b/packages/shared/src/size.test.ts'],
    ])
      assert.deepEqual(rules(from, to), [], to);
    const report = 'a/apps/mobile/src/factory/report.ts';
    assert.deepEqual(rules(report, '"b/docs/\\303\\251.ts"'), ['protected-path']);
    const cafe = 'apps/mobile/.maestro/caf\\303\\251 "1\\".yaml'.replace(' "1', ' \\"1');
    const deleted = `diff --git "a/${cafe}" "b/${cafe}"\ndeleted file mode 100644\n`;
    assert.deepEqual(
      checkDiff(deleted).map((f) => [f.rule, f.file]),
      [['deleted-test', 'apps/mobile/.maestro/café "1".yaml']],
    );
    assert.throws(() => parseDiff('diff --git x y\n'), /can't read this line/);
  });

  it("holds the app's own tests to the same rules", () => {
    const path = 'apps/mobile/src/screens/Home.test.tsx';
    /** @param {string} file @param {string[]} lines */
    const rules = (file, lines) => checkDiff(diff(file, lines)).map((f) => f.rule);
    for (const skipped of ['test.skip(', 'xit(', 'fit(', 'fdescribe(', 'it.failing('])
      assert.deepEqual(rules(path, [`+${skipped}'x', () => {});`]), ['skipped-test'], skipped);
    assert.deepEqual(rules(path, ['-  expect(a).toBe(1);']), ['removed-assertion']);
    assert.deepEqual(rules('apps/mobile/jest.config.mjs', ['-  lines: 80,', '+  lines: 60,']), [
      'lowered-threshold',
    ]);
    for (const each of [
      'describe.skip.each([1])(',
      'fit.each([1])(',
      'it.only.each`',
      'fit(',
      "describe('x', () => { fit('y', f); });",
      'it.concurrent.skip(',
    ])
      assert.deepEqual(rules(path, [`+${each}`]), ['skipped-test'], each);
    for (const call of ['  expect(fit(box)).toEqual(x);', '  addon.fit();', '  fit(box);'])
      assert.deepEqual(rules(path, [`+${call}`]), [], call);
    const jest = 'apps/mobile/jest.config.mjs';
    for (const lines of [
      ['-  global: { branches: 80, lines: 80 },', '+  global: { branches: 80, lines: 60 },'],
      ['-  statements: 80,', '+  statements: -500,'],
      ['-  coverageThreshold: { global: { lines: 80 } },'],
      ['-  lines: 80,', '+  // lines: 80,'],
      ['-  lines: 50,', '-  lines: 80,', '+  lines: 50,', '+  lines: 50,'],
    ])
      assert.deepEqual(rules(jest, lines), ['lowered-threshold'], lines.join());
    const moved = ['-  lines: 60,', '-  lines: 90,', '+  lines: 90,', '+  lines: 60,'];
    assert.deepEqual(rules(jest, moved), []);
    assert.deepEqual(rules('apps/web/vite.config.ts', ['-  threshold: 10240,']), []);
    assert.deepEqual(rules('apps/mobile/src/page.ts', ['-  lines: 80,']), []);
  });

  it('names each protected path, and a raised warning limit', () => {
    const files = checkDiff(FIXTURES['protected-path']).map((f) => f.file);
    assert.deepEqual(files, [
      '.claude/settings.json',
      '.github/workflows/release.yml',
      'spec/SPEC.md',
    ]);
    const warnings = checkDiff(
      diff('package.json', [
        '-  "lint": "eslint . --max-warnings 0",',
        '+  "lint": "eslint . --max-warnings 10",',
      ]),
    );
    assert.deepEqual(
      warnings.map((f) => f.problem),
      ['changes max-warnings from 0 to 10'],
    );
  });

  describe('an extension', () => {
    const FLOW = 'apps/extension/e2e/list.spec.ts';
    const rules = (/** @type {string} */ text) => checkDiff(text).map((f) => f.rule);

    it('protects what it is built and checked by, and what would take its place', () => {
      for (const path of [
        'apps/extension/src/factory/recorder.ts',
        'apps/extension/e2e/factory/extension.ts',
        'apps/extension/playwright.config.ts',
        'apps/extension/playwright.config.js',
        'apps/extension/e2e/playwright.config.mts',
        'apps/extension/tsconfig.json',
        'apps/extension/e2e/tsconfig.json',
        'apps/extension/scripts/build.mjs',
        'apps/extension/scripts/check-package.mjs',
        'apps/extension/scripts/zip.mjs',
        'apps/extension/scripts/e2e.mjs',
        '.factory/product.json',
        '.github/workflows/release.yml',
      ]) {
        assert.deepEqual(rules(diff(path, ['+x'])), ['protected-path'], path);
        assert.ok(rules(diff(path, ['-x'], { deleted: true })).includes('protected-path'), path);
        const away = `diff --git a/${path} b/docs/old.md\nsimilarity index 100%\n`;
        assert.ok(rules(away).includes('protected-path'), path);
      }
      for (const path of [
        ...['apps/extension/src/worker.ts', 'apps/extension/manifest.base.json'],
        ...['apps/extension/e2e/pages/list.html', 'apps/extension/scripts/icons.mjs'],
      ])
        assert.deepEqual(rules(diff(path, ['+x'])), [], path);
    });

    it('finds a flow, or a helper of one, that goes round the fixture', () => {
      for (const line of [
        "import { test } from '@playwright/test';",
        "} from 'playwright';",
        'const p = await import("playwright-core");',
        "const { chromium } = require('playwright/test');",
        "export * from '@playwright/test'",
        'await route.continue();',
        'const answer = await r.fetch();',
        "route['continue']();",
        "await context.unroute('**/*');",
        'await page.unrouteAll();',
        'const { unrouteAll } = context;',
        'const mine = test.extend({ context: async ({}, use) => {} });',
        'const mine = test.extend<{ a: string }>({});',
        'test.use({ context: other });',
        "} from '../node_modules/@playwright/test/index.mjs';",
        "  '@playwright/test',",
        "await context.route('**/*', (r) => r.abort());",
        "await page.routeFromHAR('x.har');",
        "await page.routeWebSocket('wss://x', () => {});",
        "  .route('**/*', answer);",
        'const { route } = context;',
        'await page.route.call(page, all, answer);',
        "await page /* x */ .route('**/*', answer);",
        "  route('**/*', answer);",
      ])
        for (const path of [FLOW, 'apps/extension/e2e/helpers/open.ts'])
          assert.deepEqual(rules(diff(path, [`+${line}`])), ['flow-bypass'], line);
      for (const line of [
        "import { expect, test } from './factory/extension.ts';",
        "test('plays a playwright', async ({ page, sample }) => {",
        "await sample(address, 'plain', { status: 500 });",
        "await expect(page.getByText('playwright')).toBeVisible();",
        "await page.getByRole('button', { name: 'Continue' }).click();",
        "await page.locator('.skip-link').click();",
        "await page.locator('a.skip-link').click();",
        "test('shows the route (A to B)', async ({ page }) => {",
        "await sample('https://www.example.com/route(1)', 'plain');",
      ])
        assert.deepEqual(rules(diff(FLOW, [`+${line}`])), [], line);
      assert.deepEqual(rules(diff('apps/extension/src/worker.ts', ['+await api.fetch(x);'])), []);
      assert.deepEqual(rules(diff('e2e/smoke.spec.ts', ["+import '@playwright/test';"])), []);
    });

    it('finds a change to the script that runs the flows, but not to its comma', () => {
      const was = '"e2e": "node apps/extension/scripts/e2e.mjs"';
      const changed = (/** @type {string[]} */ ...lines) => rules(diff('package.json', lines));
      const lists = '+"e2e": "node apps/extension/scripts/e2e.mjs --list",';
      assert.deepEqual(changed(`-${was},`, lists), ['flow-bypass']);
      assert.deepEqual(changed(`-${was}`), ['flow-bypass']);
      assert.deepEqual(changed(`-${was}`, `+${was},`, '+"lint": "eslint ."'), []);
      assert.deepEqual(changed('-"e2e": "playwright test"', '+"e2e": "playwright test -x"'), []);
    });

    it("finds a tsconfig that puts another file in Playwright's place", () => {
      const added = (/** @type {string} */ line) => rules(diff('tsconfig.base.json', [`+${line}`]));
      for (const name of ['@playwright/test', 'playwright', '*', '@*/test'])
        assert.deepEqual(added(`"paths": { "${name}": ["./x.ts"] }`), ['flow-bypass'], name);
      for (const line of ['"@app/*": ["./src/*"]', '"include": ["*.ts"]'])
        assert.deepEqual(added(line), [], line);
    });

    it('finds a flow that is deleted, skipped, expected to fail, or proves less', () => {
      assert.deepEqual(rules(diff(FLOW, ['-x'], { deleted: true })), ['deleted-test']);
      for (const line of [
        ...["test.skip('a', async () => {", "test.fixme('a', async () => {", 'test.only('],
        ...["test.describe.skip('a', () => {", 'test.fail();', "test.fail('a', async () => {"],
        ...['testInfo.skip();', 'testInfo.fail(true);'],
        ...[
          "test.info().skip(true, 'later');",
          'test.info().fixme();',
          'info.skip();',
          '  .skip();',
        ],
        ...[
          "test.describe.fixme('a', () => {",
          "test['skip']('a')",
          'const { skip } = test.info();',
          '  skip,',
          '  skip: later,',
        ],
      ])
        assert.ok(rules(diff(FLOW, [`+${line}`])).includes('skipped-test'), line);
      assert.deepEqual(rules(diff(FLOW, ['-  await expect(a).toBeVisible();'])), [
        'removed-assertion',
      ]);
      const test = (/** @type {string} */ title) => `test('${title}', async ({ page }) => {`;
      assert.deepEqual(rules(diff(FLOW, [`-${test('a @smoke')}`, `+${test('a')}`])), [
        'skipped-test',
      ]);
      assert.deepEqual(rules(diff(FLOW, [`-${test('a @smoke')}`, `+${test('b @smoke')}`])), []);
    });

    it('finds a rename that takes a flow or a test out of the run', () => {
      const rename = (/** @type {string} */ from, /** @type {string} */ to) =>
        rules(`diff --git a/${from} b/${to}\nsimilarity index 100%\n`);
      const unit = 'apps/extension/src/stored.test.ts';
      for (const [from, to] of [
        [FLOW, 'apps/extension/e2e/list.ts'],
        [FLOW, 'apps/extension/list.spec.ts'],
        [FLOW, 'apps/extension/src/list.spec.ts'],
        [unit, 'apps/extension/src/stored.spec.ts'],
        [unit, 'apps/extension/stored.test.ts'],
      ])
        assert.deepEqual(rename(from, to), ['deleted-test'], to);
      assert.deepEqual(rename(FLOW, 'apps/extension/e2e/more/list.spec.ts'), []);
      assert.deepEqual(rename(unit, 'packages/shared/src/stored.test.ts'), []);
    });

    it('finds nothing in the flows of the template', () => {
      const folder = new URL(
        '../../plugins/factory/templates/extension/apps/extension/e2e/',
        import.meta.url,
      );
      for (const name of ['content.spec.ts', 'settings.spec.ts', 'site.ts']) {
        const lines = readFileSync(new URL(name, folder), 'utf8').split(/\r?\n/);
        const added = lines.map((line) => `+${line}`);
        assert.deepEqual(rules(diff(`apps/extension/e2e/${name}`, added)), [], name);
      }
    });
  });

  it('runs as a CLI: exit 0 when clean, 1 with findings, 2 on bad usage', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-constraint-'));
    try {
      writeFileSync(join(dir, 'clean.diff'), FIXTURES.clean);
      writeFileSync(join(dir, 'stub.diff'), FIXTURES.stub);
      const run = (/** @type {string[]} */ args) =>
        spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
      const clean = run(['--diff', join(dir, 'clean.diff')]);
      assert.equal(clean.status, 0, clean.stderr);
      assert.deepEqual(JSON.parse(clean.stdout), { ok: true, findings: [] });
      const stub = run(['--diff', join(dir, 'stub.diff')]);
      assert.equal(stub.status, 1);
      assert.equal(JSON.parse(stub.stdout).findings[0].rule, 'stub');
      assert.equal(run([]).status, 2);
      assert.equal(run(['--pr', '3', '--diff', 'x']).status, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

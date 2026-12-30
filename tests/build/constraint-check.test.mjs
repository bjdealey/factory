// @ts-check
// T38: the constraint check finds each forbidden pattern in a fixture diff, and nothing in a
// clean one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

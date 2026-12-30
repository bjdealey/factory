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

// @ts-check
// T19: the Stop / SubagentStop quality gate, run as Claude Code runs it, in real git repos with
// pnpm and the ledger CLI replaced by fakes (fake-pnpm.mjs, fake-ledger.mjs).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

const GATE = fileURLToPath(
  new URL('../../plugins/factory/guard/quality-gate.mjs', import.meta.url),
);
const FAKE_PNPM = fileURLToPath(new URL('./fake-pnpm.mjs', import.meta.url));
const FAKE_LEDGER = fileURLToPath(new URL('./fake-ledger.mjs', import.meta.url));

/** @type {string} */
let root;
/** @type {string} */
let shims;
let count = 0;

/** @param {string[]} args @param {string} cwd */
function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * A product repo: develop with one commit, then `branch` checked out.
 * @param {{ branch?: string, stage?: string | null, dirty?: boolean, ahead?: boolean, check?: object }} [opts]
 */
function makeRepo({
  branch = 'feat/12-login',
  stage = 'build',
  dirty = true,
  ahead = false,
  check,
} = {}) {
  const dir = join(root, `repo-${++count}`);
  mkdirSync(dir, { recursive: true });
  git(['init', '-q', '-b', 'develop'], dir);
  git(['config', 'user.email', 'test@example.com'], dir);
  git(['config', 'user.name', 'Test'], dir);
  git(['config', 'commit.gpgsign', 'false'], dir);
  writeFileSync(join(dir, '.gitignore'), '.factory/\ncheck.json\npnpm-calls.log\n');
  writeFileSync(join(dir, 'index.ts'), 'export const a = 1;\n');
  git(['add', '-A'], dir);
  git(['commit', '-q', '-m', 'init'], dir);
  if (branch !== 'develop') git(['checkout', '-q', '-b', branch], dir);
  if (ahead) {
    writeFileSync(join(dir, 'b.ts'), 'export const b = 2;\n');
    git(['add', '-A'], dir);
    git(['commit', '-q', '-m', 'feat: b'], dir);
  }
  if (dirty) writeFileSync(join(dir, 'index.ts'), 'export const a: string = 1;\n');
  if (stage) {
    mkdirSync(join(dir, '.factory'), { recursive: true });
    writeFileSync(join(dir, '.factory', 'ledger.json'), JSON.stringify({ stage }));
  }
  if (check) writeFileSync(join(dir, 'check.json'), JSON.stringify(check));
  return dir;
}

/**
 * Runs the gate once.
 * @param {string} cwd
 * @param {Record<string, unknown>} [extra]  more hook input
 * @param {Record<string, string>} [env]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string, ms: number }>}
 */
function gate(cwd, extra = {}, env = {}) {
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return new Promise((done, fail) => {
    const start = performance.now();
    const child = spawn(process.execPath, [GATE], {
      cwd,
      env: {
        ...process.env,
        [pathKey]: `${shims}${delimiter}${process.env[pathKey]}`,
        CLAUDE_PROJECT_DIR: cwd,
        FACTORY_LEDGER_BIN: FAKE_LEDGER,
        FAKE_LEDGER_LOG: join(cwd, 'ledger-calls.log'),
        ...env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr, ms: performance.now() - start }));
    child.stdin.end(
      typeof extra === 'string'
        ? extra
        : JSON.stringify({
            session_id: 's1',
            cwd,
            hook_event_name: 'Stop',
            stop_hook_active: false,
            ...extra,
          }),
    );
  });
}

/** @param {string} dir */
const pnpmRuns = (dir) =>
  existsSync(join(dir, 'pnpm-calls.log'))
    ? readFileSync(join(dir, 'pnpm-calls.log'), 'utf8').trim().split('\n')
    : [];
/** @param {string} dir */
const ledgerCalls = (dir) =>
  existsSync(join(dir, 'ledger-calls.log'))
    ? readFileSync(join(dir, 'ledger-calls.log'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];
/** @param {string} dir */
const state = (dir) =>
  JSON.parse(readFileSync(join(dir, '.factory', 'quality-gate.json'), 'utf8')).sessions;

const TYPE_ERROR = {
  exit: 1,
  output: Array.from({ length: 60 }, (_, k) =>
    k === 2
      ? "index.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'."
      : `line ${k}`,
  ).join('\n'),
};

before(() => {
  root = mkdtempSync(join(tmpdir(), 'factory-gate-'));
  shims = join(root, 'bin');
  mkdirSync(shims);
  writeFileSync(join(shims, 'pnpm.cmd'), `@"${process.execPath}" "${FAKE_PNPM}" %*\r\n`);
  writeFileSync(join(shims, 'pnpm'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_PNPM}" "$@"\n`);
  chmodSync(join(shims, 'pnpm'), 0o755);
});

after(() => rmSync(root, { recursive: true, force: true }));

describe('quality gate: when it runs', () => {
  it('lets a clean pass through, after running the check against develop', async () => {
    const dir = makeRepo({ check: { exit: 0, output: 'all good' } });
    const r = await gate(dir);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.deepEqual(pnpmRuns(dir), ['-s factory:check base=develop']);
  });

  it('runs with commits ahead of develop and a clean tree', async () => {
    const dir = makeRepo({ dirty: false, ahead: true, check: TYPE_ERROR });
    assert.equal((await gate(dir)).code, 2);
  });

  it('skips when there is nothing to check', async () => {
    const dir = makeRepo({ dirty: false, check: TYPE_ERROR });
    assert.equal((await gate(dir)).code, 0);
    assert.deepEqual(pnpmRuns(dir), []);
  });

  for (const stage of ['define', 'gate1', 'gate2', 'released', 'blocked']) {
    it(`skips while the ledger stage is ${stage}`, async () => {
      const dir = makeRepo({ stage, check: TYPE_ERROR });
      assert.equal((await gate(dir)).code, 0);
      assert.deepEqual(pnpmRuns(dir), []);
    });
  }

  for (const stage of ['build', 'verify', 'operate']) {
    it(`runs while the ledger stage is ${stage}`, async () => {
      const dir = makeRepo({ stage, check: TYPE_ERROR });
      assert.equal((await gate(dir)).code, 2);
    });
  }

  it('with no ledger (a cloud run), runs on feat/fix/chore/claude branches only', async () => {
    for (const branch of ['feat/1-a', 'fix/2-b', 'chore/3-c', 'claude/4-d']) {
      const dir = makeRepo({ branch, stage: null, check: TYPE_ERROR });
      assert.equal((await gate(dir)).code, 2, branch);
    }
    for (const branch of ['experiment/x', 'release/v1', 'develop']) {
      const dir = makeRepo({ branch, stage: null, check: TYPE_ERROR });
      assert.equal((await gate(dir)).code, 0, branch);
      assert.deepEqual(pnpmRuns(dir), [], branch);
    }
  });

  it('never traps Claude on unreadable hook input', async () => {
    const dir = makeRepo({ check: TYPE_ERROR });
    const r = await gate(dir, /** @type {any} */ ('not json'));
    assert.equal(r.code, 0);
  });
});

describe('quality gate: blocking', () => {
  it('blocks a failure with the first 40 lines of output', async () => {
    const dir = makeRepo({ check: TYPE_ERROR });
    const r = await gate(dir);
    assert.equal(r.code, 2);
    const lines = r.stderr.trimEnd().split('\n');
    assert.match(lines[0], /^factory:check failed/);
    assert.equal(lines.length, 41);
    assert.match(r.stderr, /TS2322/);
    assert.doesNotMatch(r.stderr, /line 40\b/);
    assert.equal(state(dir)['s1:main'].blocks, 1);
  });

  it('after 3 blocks in a row, lets the stop through and blocks the ledger', async () => {
    const dir = makeRepo({ check: TYPE_ERROR });
    const codes = [];
    let last;
    for (let k = 0; k < 4; k++) {
      last = await gate(dir, { stop_hook_active: k > 0 });
      codes.push(last.code);
    }
    assert.deepEqual(codes, [2, 2, 2, 0]);
    const message = JSON.parse(String(last?.stdout)).systemMessage;
    assert.match(message, /still failing after 3 tries/);
    assert.deepEqual(ledgerCalls(dir), [
      [
        'block',
        "quality gate failed 3x: index.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'.",
        '--issue',
        '12',
      ],
    ]);
    assert.equal(state(dir)['s1:main'], undefined, 'the count starts again');
  });

  it('counts only consecutive blocks: a fresh stop starts again', async () => {
    const dir = makeRepo({ check: TYPE_ERROR });
    await gate(dir);
    await gate(dir, { stop_hook_active: true });
    assert.equal(state(dir)['s1:main'].blocks, 2);
    await gate(dir, { stop_hook_active: false });
    assert.equal(state(dir)['s1:main'].blocks, 1);
  });

  it('counts each subagent on its own', async () => {
    const dir = makeRepo({ check: TYPE_ERROR });
    await gate(dir);
    await gate(dir, {
      hook_event_name: 'SubagentStop',
      agent_id: 'a7',
      agent_type: 'workflow-subagent',
    });
    await gate(dir, { hook_event_name: 'SubagentStop', agent_id: 'a7', stop_hook_active: true });
    assert.equal(state(dir)['s1:main'].blocks, 1);
    assert.equal(state(dir)['s1:a7'].blocks, 2);
  });

  it('a pass clears the count', async () => {
    const dir = makeRepo({ check: TYPE_ERROR });
    await gate(dir);
    writeFileSync(join(dir, 'check.json'), JSON.stringify({ exit: 0 }));
    assert.equal((await gate(dir, { stop_hook_active: true })).code, 0);
    assert.equal(state(dir)['s1:main'], undefined);
  });

  it('with no ledger, releases after 3 blocks and says to mark the issue blocked', async () => {
    const dir = makeRepo({ branch: 'claude/7-fix', stage: null, check: TYPE_ERROR });
    for (let k = 0; k < 3; k++) await gate(dir, { stop_hook_active: k > 0 });
    const r = await gate(dir, { stop_hook_active: true });
    assert.equal(r.code, 0);
    assert.match(JSON.parse(r.stdout).systemMessage, /Mark the issue blocked/);
    assert.deepEqual(ledgerCalls(dir), []);
  });

  it('blocks on a timeout, stops the check, and counts it as a failure', async () => {
    const dir = makeRepo({ check: { exit: 0, sleepMs: 8000, output: 'slow' } });
    const r = await gate(dir, {}, { FACTORY_CHECK_TIMEOUT_MS: '1000' });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /^factory:check timed out/);
    assert.ok(r.ms < 6000, `took ${Math.round(r.ms)} ms`);
    assert.equal(state(dir)['s1:main'].blocks, 1);
  });
});

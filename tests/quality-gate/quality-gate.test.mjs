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
  writeFileSync(
    join(dir, '.gitignore'),
    '.factory/\n.claude/worktrees/\ncheck.json\npnpm-calls.log\nledger-calls.log\n',
  );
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

  /** Squash-merges HEAD into develop, as GitHub does, and comes back. @param {string} dir */
  const squash = (dir) => {
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], dir);
    git(['checkout', '-q', 'develop'], dir);
    git(['merge', '-q', '--squash', branch], dir);
    git(['commit', '-q', '-m', 'feat: squashed'], dir);
    git(['checkout', '-q', branch], dir);
  };
  /** @param {string} dir @param {string} file @param {string} text */
  const commit = (dir, file, text) => {
    writeFileSync(join(dir, file), text);
    git(['add', '-A'], dir);
    git(['commit', '-q', '-m', `change ${file}`], dir);
  };

  it('skips once a branch of several commits has been squash-merged, and develop moved on', async () => {
    const dir = makeRepo({ dirty: false, ahead: true, check: TYPE_ERROR });
    commit(dir, 'b.ts', 'export const b = 3;\n');
    commit(dir, 'c.ts', 'export const c = 1;\n');
    assert.equal((await gate(dir)).code, 2, 'not merged yet');
    squash(dir);
    git(['checkout', '-q', 'develop'], dir);
    commit(dir, 'other.ts', 'export const other = 1;\n');
    git(['checkout', '-q', 'feat/12-login'], dir);
    const r = await gate(dir);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(pnpmRuns(dir).length, 1, 'only the check before the merge');
    assert.ok(r.ms < 2000, `decided in ${Math.round(r.ms)} ms`);
  });

  it('still runs after a squash merge for new changes, a new commit or a conflict', async () => {
    const merged = () => {
      const dir = makeRepo({ dirty: false, ahead: true, check: TYPE_ERROR });
      squash(dir);
      return dir;
    };
    const dirty = merged();
    writeFileSync(join(dirty, 'b.ts'), 'export const b = 4;\n');
    assert.equal((await gate(dirty)).code, 2);
    const untracked = merged();
    git(['config', 'status.showUntrackedFiles', 'no'], untracked);
    writeFileSync(join(untracked, 'new.ts'), 'export const n = 1;\n');
    assert.equal((await gate(untracked)).code, 2, 'a new file git is told not to show');
    const unreadable = merged();
    writeFileSync(join(unreadable, '.git', 'index'), 'not an index');
    assert.equal((await gate(unreadable)).code, 2, 'git status fails');
    const more = merged();
    commit(more, 'c.ts', 'export const c = 1;\n');
    assert.equal((await gate(more)).code, 2);
    const conflict = merged();
    git(['checkout', '-q', 'develop'], conflict);
    commit(conflict, 'b.ts', 'export const b = 9;\n');
    git(['checkout', '-q', 'feat/12-login'], conflict);
    assert.equal((await gate(conflict)).code, 2);
  });

  it('never fetches in a partial clone, and runs when that keeps it from deciding', async () => {
    const source = makeRepo({ dirty: false, ahead: true });
    git(['config', 'uploadpack.allowFilter', 'true'], source);
    git(['checkout', '-q', 'develop'], source);
    commit(source, 'b.ts', 'export const b = 9;\n');
    git(['checkout', '-q', 'feat/12-login'], source);
    const clone = join(root, `partial-${++count}`);
    const url = `file://${source.replaceAll('\\', '/').replace(/^(?!\/)/, '/')}`;
    git(['clone', '-q', '--filter=blob:none', url, clone], root);
    mkdirSync(join(clone, '.factory'));
    writeFileSync(join(clone, '.factory', 'ledger.json'), JSON.stringify({ stage: 'build' }));
    writeFileSync(join(clone, 'check.json'), JSON.stringify(TYPE_ERROR));
    const missing = () => git(['rev-list', '--objects', '--all', '--missing=print'], clone);
    const before = missing();
    assert.match(before, /^\?/m, 'the clone lacks some files');
    assert.equal((await gate(clone)).code, 2);
    assert.equal(missing(), before);
  });

  it("runs when git can't work out the merge", async () => {
    const dir = makeRepo({ dirty: false, check: TYPE_ERROR });
    git(['checkout', '-q', '--orphan', 'feat/13-unrelated'], dir);
    git(['commit', '-q', '-m', 'unrelated history'], dir);
    assert.equal((await gate(dir)).code, 2);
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

/**
 * What Claude Code 2.1.358 sent for an agent started with isolation: worktree, with its paths and
 * ids replaced. For an agent without, cwd is the session's folder and the rest is the same.
 */
const PAYLOAD = JSON.parse(
  readFileSync(new URL('./fixtures/subagent-stop-worktree.json', import.meta.url), 'utf8'),
);

/** A linked worktree with an uncommitted change and a failing check. @param {string} dir */
function addWorktree(dir, name = 'agent-a7') {
  const tree = join(dir, '.claude', 'worktrees', name);
  git(['worktree', 'add', '-q', '-b', `feat/${++count}-${name}`, tree], dir);
  writeFileSync(join(tree, 'index.ts'), 'export const a: string = 1;\n');
  writeFileSync(join(tree, 'check.json'), JSON.stringify(TYPE_ERROR));
  return tree;
}

describe('quality gate: subagents', () => {
  /** @param {string} cwd @param {string} session @param {Record<string, unknown>} [extra] */
  const subagentStop = (cwd, session, extra = {}) =>
    gate(cwd, { ...PAYLOAD, cwd, ...extra }, { CLAUDE_PROJECT_DIR: session });

  it('checks an agent in a worktree of its own, and can block it', async () => {
    const dir = makeRepo({ check: TYPE_ERROR });
    const tree = addWorktree(dir);
    assert.equal((await subagentStop(tree, dir)).code, 2);
    assert.equal(pnpmRuns(tree).length, 1);
    mkdirSync(join(tree, 'src'));
    writeFileSync(join(tree, 'src', 'check.json'), JSON.stringify(TYPE_ERROR));
    assert.equal((await subagentStop(join(tree, 'src'), dir)).code, 2, 'from a folder inside it');
    assert.equal((await subagentStop(tree, '')).code, 2, "the session's folder is unknown");
  });

  it("lets an agent in the session's checkout through, but not the session itself", async () => {
    const dir = makeRepo({ check: TYPE_ERROR });
    const r = await subagentStop(dir, dir);
    assert.equal(r.code, 0);
    assert.deepEqual(pnpmRuns(dir), []);
    assert.ok(r.ms < 2000, `decided in ${Math.round(r.ms)} ms`);
    assert.equal((await gate(dir)).code, 2);
  });

  it('knows a session that itself runs in a linked worktree', async () => {
    const dir = makeRepo({ dirty: false });
    const session = addWorktree(dir, 'session');
    assert.equal((await subagentStop(session, session)).code, 0);
    assert.deepEqual(pnpmRuns(session), []);
    assert.equal((await gate(session)).code, 2, "the session's own stop");
    assert.equal((await subagentStop(addWorktree(dir), session)).code, 2, "another's worktree");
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

  it("finds the installed plugin's ledger CLI, in scripts/ or, before 0.11.1, in bin/", async () => {
    for (const folder of ['scripts', 'bin']) {
      const dir = makeRepo({ check: TYPE_ERROR });
      const config = join(root, `config-${folder}`);
      const at = join(config, 'plugins', 'cache', 'factory', 'factory', '0.11.1', folder);
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'ledger.mjs'), readFileSync(FAKE_LEDGER, 'utf8'));
      const env = { FACTORY_LEDGER_BIN: '', CLAUDE_PLUGIN_ROOT: '', CLAUDE_CONFIG_DIR: config };
      for (let k = 0; k < 4; k++) await gate(dir, { stop_hook_active: k > 0 }, env);
      assert.equal(ledgerCalls(dir).length, 1, folder);
    }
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
    const tree = addWorktree(dir);
    const stop = { hook_event_name: 'SubagentStop', agent_id: 'a7' };
    const session = { CLAUDE_PROJECT_DIR: dir };
    await gate(tree, stop, session);
    await gate(tree, { ...stop, stop_hook_active: true }, session);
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

/** @param {string} name what Vitest 5.1.2 printed, through factory-check.mjs, by name */
const captured = (name) =>
  readFileSync(new URL(`./fixtures/vitest-${name}.txt`, import.meta.url), 'utf8');

/** The tests that fail in the captured runs. */
const THREE = [
  'packages/x/src/todo.test.ts > todos > adds one',
  'packages/x/src/todo.test.ts > todos > lists > all',
  'packages/x/src/todo.test.ts > waits 5ms',
];

/** factory:check failing on `tests`, as Vitest names them. @param {string[]} tests */
const failing = (tests, more = '') => ({
  exit: 1,
  output: [
    'factory:check › test',
    ...tests.map((name) => ` FAIL  ${name}\nAssertionError: expected 1 to be 2\n`),
    more,
    ` Test Files  1 failed (1)\n      Tests  ${tests.length} failed | 4 passed (9)`,
    'factory:check: test failed\n',
  ].join('\n'),
});
const FOURTH = 'packages/x/src/todo.test.ts > todos > removes one';

/** @param {string} dir @param {object} check */
const setCheck = (dir, check) => writeFileSync(join(dir, 'check.json'), JSON.stringify(check));
/** @param {string} dir */
const givenUp = (dir) =>
  JSON.parse(readFileSync(join(dir, '.factory', 'quality-gate.json'), 'utf8')).givenUp;

/**
 * Stops until the gate lets one through, 4 times at most, and returns the exit codes.
 * @param {string} dir
 * @param {Record<string, unknown>} [extra]
 */
async function stopUntilLetGo(dir, extra = {}) {
  const codes = [];
  while (codes.length < 4 && codes.at(-1) !== 0) {
    codes.push((await gate(dir, { ...extra, stop_hook_active: codes.length > 0 })).code);
  }
  return codes;
}

describe('quality gate: what it gave up on', () => {
  it('lets later stops through for the same tests, in any session, until another one fails', async () => {
    const dir = makeRepo({ check: { exit: 1, output: captured('failed') } });
    assert.deepEqual(await stopUntilLetGo(dir), [2, 2, 2, 0]);
    assert.deepEqual(givenUp(dir)['feat/12-login'].failures, THREE);

    for (const session_id of ['s1', 's2']) {
      const r = await gate(dir, { session_id });
      assert.equal(r.code, 0, r.stderr);
      const { systemMessage } = JSON.parse(r.stdout);
      assert.match(systemMessage, /already gave up on.*CI decides/);
      for (const name of THREE) assert.ok(systemMessage.includes(name), name);
    }
    assert.equal(ledgerCalls(dir).length, 1, 'the ledger is blocked once');

    setCheck(dir, failing([...THREE, FOURTH]));
    assert.deepEqual(await stopUntilLetGo(dir, { session_id: 's3' }), [2, 2, 2, 0]);
    assert.deepEqual(givenUp(dir)['feat/12-login'].failures, [...THREE, FOURTH]);
    setCheck(dir, failing([FOURTH]));
    assert.equal((await gate(dir)).code, 0, 'fewer of them');
  });

  it('knows a test by its name, however Vitest prints it', async () => {
    const dir = makeRepo({ check: { exit: 1, output: captured('failed') } });
    await stopUntilLetGo(dir);
    const timed = THREE.map((name) => (name.endsWith('5ms') ? name : `${name} 12ms`));
    for (const output of [
      captured('failed-colour-project-retry'),
      failing(timed).output,
      failing([`${THREE[0]} (3 times)`, `${THREE[1]} (2 times in initial run)`]).output,
      failing(THREE.map((name) => name.replaceAll('/', '\\'))).output.replaceAll('\n', '\r\n'),
    ]) {
      setCheck(dir, { exit: 1, output });
      const r = await gate(dir);
      assert.equal(r.code, 0, r.stderr);
    }
    // The timing can be part of the title, so another one is another test.
    setCheck(dir, failing(['packages/x/src/todo.test.ts > waits 10ms']));
    assert.equal((await gate(dir)).code, 2);
  });

  it('always blocks for anything but known failing tests', async () => {
    const dir = makeRepo({ check: failing(THREE) });
    await stopUntilLetGo(dir);
    const known = failing(THREE).output;
    /** @type {Record<string, object>} */
    const others = {
      typecheck: { exit: 1, output: `${known}factory:check: typecheck failed\n` },
      lint: { exit: 1, output: 'factory:check › lint\nfactory:check: lint failed\n' },
      format: { exit: 1, output: 'factory:check: format failed\n' },
      'a suite that did not load': { exit: 1, output: captured('failed-suite') },
      'an unhandled error': { exit: 1, output: captured('failed-unhandled') },
      'a teardown that failed': { exit: 1, output: captured('failed-teardown') },
      uncovered: failing(THREE, 'ERROR: Uncovered lines (9) exceed global threshold (2)'),
      coverage: failing(THREE, 'ERROR: Coverage for lines (10%) does not meet global threshold'),
      'a failure without a name': { exit: 1, output: known.replace('3 failed', '4 failed') },
      'no count': { exit: 1, output: known.replace('3 failed', 'x') },
      'no step': { exit: 1, output: known.replace('factory:check: test failed', '') },
      nothing: { exit: 1, output: '' },
      'too many to remember': failing(Array.from({ length: 201 }, (_, k) => `a.test.ts > t${k}`)),
    };
    for (const [what, check] of Object.entries(others)) {
      setCheck(dir, check);
      assert.equal((await gate(dir)).code, 2, what);
    }
    setCheck(dir, { ...failing(THREE), sleepMs: 8000 });
    assert.equal((await gate(dir, {}, { FACTORY_CHECK_TIMEOUT_MS: '700' })).code, 2, 'a timeout');
  });

  it('never remembers a failure that is not a named test, or that it did not block 3 times', async () => {
    for (const output of [
      'factory:check: lint failed\n',
      captured('failed-suite'),
      captured('failed-unhandled'),
    ]) {
      const dir = makeRepo({ check: { exit: 1, output } });
      assert.deepEqual(await stopUntilLetGo(dir), [2, 2, 2, 0]);
      assert.deepEqual(givenUp(dir), {});
      assert.equal((await gate(dir)).code, 2);
    }
    const dir = makeRepo({ check: failing(THREE) });
    for (let k = 0; k < 3; k++) await gate(dir, { stop_hook_active: k > 0 });
    setCheck(dir, failing([...THREE, FOURTH]));
    assert.equal((await gate(dir, { stop_hook_active: true })).code, 0);
    assert.deepEqual(givenUp(dir)['feat/12-login'].failures, THREE, 'the fourth is new');
  });

  it("keeps a set per branch, and only that branch's own pass clears it", async () => {
    const dir = makeRepo({ check: failing(THREE) });
    await stopUntilLetGo(dir);
    git(['checkout', '-q', '-b', 'feat/13-other'], dir);
    assert.equal((await gate(dir)).code, 2, 'not known on this branch');
    setCheck(dir, { exit: 0 });
    assert.equal((await gate(dir)).code, 0);
    assert.deepEqual(Object.keys(givenUp(dir)), ['feat/12-login']);
    git(['checkout', '-q', 'feat/12-login'], dir);
    assert.equal((await gate(dir)).code, 0);
    assert.deepEqual(givenUp(dir), {});
    setCheck(dir, failing(THREE));
    assert.equal((await gate(dir)).code, 2, 'forgotten after a pass');
  });

  it('keeps the 20 newest branches, and reads an older or damaged file', async () => {
    const dir = makeRepo({ check: failing(THREE) });
    const file = join(dir, '.factory', 'quality-gate.json');
    const old = Array.from({ length: 20 }, (_, k) => [
      `feat/${k}`,
      { failures: ['a > b'], at: `2026-01-${String(k + 1).padStart(2, '0')}T00:00:00Z` },
    ]);
    writeFileSync(file, JSON.stringify({ sessions: {}, givenUp: Object.fromEntries(old) }));
    await stopUntilLetGo(dir);
    const branches = Object.keys(givenUp(dir));
    assert.equal(branches.length, 20);
    assert.ok(branches.includes('feat/12-login') && !branches.includes('feat/0'));
    for (const text of [
      '{"sessions":{}}',
      '{"givenUp":[1],"sessions":{"s1:main":3}}',
      '{"givenUp":{"feat/12-login":{"failures":"x","at":"2026-01-01"}}}',
      '{"givenUp":{"feat/12-login":{"failures":[null,3],"at":"2026-01-01"}}}',
      'null',
      '{',
    ]) {
      writeFileSync(file, text);
      assert.equal((await gate(dir)).code, 2, text);
      assert.equal(state(dir)['s1:main'].blocks, 1, text);
    }
  });

  it('reads a flood of blank lines quickly', async () => {
    const check = failing(THREE, `${'\n'.repeat(200_000)}${' \n'.repeat(100_000)}`);
    const r = await gate(makeRepo({ check }));
    assert.equal(r.code, 2);
    assert.ok(r.ms < 10_000, `took ${Math.round(r.ms)} ms`);
  });

  it('still counts, gives up and blocks the ledger with wrong types in the file', async () => {
    const dir = makeRepo({ check: failing(THREE) });
    const at = '2026-12-01T00:00:00Z';
    /** @param {unknown} blocks */
    const damage = (blocks) =>
      writeFileSync(
        join(dir, '.factory', 'quality-gate.json'),
        JSON.stringify({
          sessions: { 's1:main': { blocks, at, tests: 'x' } },
          givenUp: { 'feat/12-login': { failures: 'x', at } },
        }),
      );
    damage('3');
    assert.equal((await gate(dir, { stop_hook_active: true })).code, 2);
    damage(3);
    assert.equal((await gate(dir, { stop_hook_active: true })).code, 0);
    assert.equal(ledgerCalls(dir).length, 1);
  });

  it('keeps what another worktree wrote while the check ran', async () => {
    const dir = makeRepo({ check: { ...failing(THREE), sleepMs: 1500 } });
    const file = join(dir, '.factory', 'quality-gate.json');
    const running = gate(dir);
    const deadline = Date.now() + 10_000;
    while (!pnpmRuns(dir).length && Date.now() < deadline)
      await new Promise((done) => setTimeout(done, 20));
    const at = '2026-12-01T00:00:00Z';
    const theirs = {
      sessions: { 's9:a1': { blocks: 2, at, tests: [] } },
      givenUp: { 'feat/9-theirs': { failures: ['a > b'], at } },
    };
    writeFileSync(file, JSON.stringify(theirs));
    assert.equal((await running).code, 2);
    assert.deepEqual(givenUp(dir), theirs.givenUp);
    assert.deepEqual(state(dir)['s9:a1'], theirs.sessions['s9:a1']);
    assert.equal(state(dir)['s1:main'].blocks, 1);
  });
});

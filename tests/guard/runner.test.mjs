// @ts-check
// T14–T18: runs every case in cases.json through guard.mjs as Claude Code would (JSON on stdin,
// exit 0 to allow, exit 2 and one stderr line to block), in throwaway repos, with gh replaced
// by gh-stub.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import {
  BUDGET_MS,
  lookupBudget,
  prBase,
  runWorkflow,
} from '../../plugins/factory/guard/lib/gh-lookup.mjs';

const GUARD = fileURLToPath(new URL('../../plugins/factory/guard/guard.mjs', import.meta.url));
const STUB = fileURLToPath(new URL('./gh-stub.mjs', import.meta.url));
const RULES = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9'];

/**
 * @typedef {object} Case
 * @property {string} id
 * @property {string} rule
 * @property {'allow' | 'deny'} expect
 * @property {string} tool
 * @property {Record<string, unknown>} input
 * @property {string} [repo]
 * @property {string} [agent]
 */
/** @type {{ cases: Case[] }} */
const { cases } = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));

/** The folders cases run in: branch checked out, and ledger stage (null: no ledger). */
const REPOS = /** @type {Record<string, { branch: string | null, stage: string | null }>} */ ({
  feature: { branch: 'feat/12-thing', stage: 'build' },
  release: { branch: 'release/v1', stage: 'verify' },
  main: { branch: 'main', stage: 'build' },
  develop: { branch: 'develop', stage: 'build' },
  define: { branch: 'feat/1-define', stage: 'define' },
  outside: { branch: null, stage: null },
});

/** @type {string} */
let root;
/** @type {string} */
let home;

/** @param {string} name */
const repoDir = (name) => join(root, name === 'outside' ? 'outside' : `repo-${name}`);

/**
 * @param {string} dir
 * @param {string | null} branch
 * @param {string | null} stage
 */
function makeRepo(dir, branch, stage) {
  mkdirSync(join(dir, 'app'), { recursive: true });
  if (branch) {
    mkdirSync(join(dir, '.git'), { recursive: true });
    writeFileSync(join(dir, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
  }
  if (stage) {
    mkdirSync(join(dir, '.factory'), { recursive: true });
    writeFileSync(join(dir, '.factory', 'ledger.json'), JSON.stringify({ stage }));
  }
}

/**
 * @param {unknown} value
 * @param {Record<string, string>} vars
 * @returns {unknown}
 */
function fill(value, vars) {
  if (typeof value === 'string') return value.replace(/\{(repo|home)\}/g, (_, k) => vars[k]);
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  }
  return value;
}

/**
 * Runs guard.mjs once.
 * @param {Record<string, unknown>} payload
 * @param {string} cwd
 * @param {Record<string, string>} [extraEnv]
 * @returns {Promise<{ code: number | null, stderr: string, ms: number }>}
 */
export function runGuard(payload, cwd, extraEnv = {}) {
  return new Promise((done, fail) => {
    const start = performance.now();
    const child = spawn(process.execPath, [GUARD], {
      cwd,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        CLAUDE_PROJECT_DIR: cwd,
        FACTORY_GH_BIN: STUB,
        ...extraEnv,
      },
      windowsHide: true,
    });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', fail);
    child.on('close', (code) => done({ code, stderr, ms: performance.now() - start }));
    child.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
}

/**
 * @param {Case} c
 */
function payloadFor(c) {
  const cwd = repoDir(c.repo ?? 'feature');
  return {
    cwd,
    payload: {
      session_id: 'test',
      transcript_path: join(root, 'transcript.jsonl'),
      cwd,
      hook_event_name: 'PreToolUse',
      permission_mode: 'default',
      tool_name: c.tool,
      tool_input: fill(c.input, { repo: cwd, home }),
      ...(c.agent ? { agent_type: c.agent } : {}),
    },
  };
}

/** @type {Map<string, { code: number | null, stderr: string, ms: number }>} */
const results = new Map();

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'factory-guard-'));
  home = join(root, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  for (const [name, r] of Object.entries(REPOS)) makeRepo(repoDir(name), r.branch, r.stage);
  makeRepo(join(root, 'repo'), 'feat/other', 'build');
  const queue = [...cases];
  const workers = Array.from({ length: 8 }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const { cwd, payload } = payloadFor(c);
      results.set(c.id, await runGuard(payload, cwd));
    }
  });
  await Promise.all(workers);
});

after(() => rmSync(root, { recursive: true, force: true }));

describe('guard cases', () => {
  it('has at least 120 cases, with 5 denies and 3 allows for every rule', () => {
    assert.ok(cases.length >= 120, `${cases.length} cases`);
    assert.equal(new Set(cases.map((c) => c.id)).size, cases.length, 'ids are unique');
    for (const rule of RULES) {
      const denies = cases.filter((c) => c.rule === rule && c.expect === 'deny').length;
      const allows = cases.filter((c) => c.rule === rule && c.expect === 'allow').length;
      assert.ok(denies >= 5 && allows >= 3, `${rule}: ${denies} denies, ${allows} allows`);
    }
  });

  for (const c of cases) {
    it(`${c.id} ${c.expect} ${c.tool}: ${JSON.stringify(c.input).slice(0, 90)}`, () => {
      const r = results.get(c.id);
      assert.ok(r, 'ran');
      if (c.expect === 'allow') {
        assert.equal(r.code, 0, `expected allow, got exit ${r.code}: ${r.stderr.trim()}`);
        assert.equal(r.stderr, '');
        return;
      }
      assert.equal(r.code, 2, `expected deny (${c.rule}), got exit ${r.code}`);
      const lines = r.stderr.trimEnd().split('\n');
      assert.equal(lines.length, 1, `one stderr line: ${r.stderr}`);
      assert.match(lines[0], /^blocked: [\w-]+: .+ — .+$/);
      assert.equal(lines[0].split(': ')[1], c.rule, lines[0]);
    });
  }
});

describe('guard in a cloud session, where gh pr view is refused (CP8)', () => {
  const cloud = { GH_STUB_NO_GRAPHQL: '1' };
  /** @param {string} tool @param {Record<string, unknown>} input */
  const call = (tool, input) =>
    runGuard(
      {
        hook_event_name: 'PreToolUse',
        cwd: repoDir('feature'),
        tool_name: tool,
        tool_input: input,
      },
      repoDir('feature'),
      cloud,
    );

  it('still sees that a PR targets main, by number, by URL or through the GitHub MCP tool', async () => {
    for (const [tool, input] of /** @type {[string, Record<string, unknown>][]} */ ([
      ['Bash', { command: 'gh pr merge 5 --repo o/r --squash' }],
      ['Bash', { command: 'gh pr merge 41 --squash' }],
      ['Bash', { command: 'gh pr merge https://github.com/o/r/pull/9 --squash' }],
      ['mcp__github__merge_pull_request', { owner: 'o', repo: 'r', pullNumber: 5 }],
    ])) {
      const r = await call(tool, input);
      assert.equal(r.code, 2, JSON.stringify(input));
      assert.match(
        r.stderr,
        /^blocked: D1: merging into main is your Gate 2/,
        JSON.stringify(input),
      );
    }
  });

  it('lets a merge into develop through, by number or through the GitHub MCP tool', async () => {
    for (const [tool, input] of /** @type {[string, Record<string, unknown>][]} */ ([
      ['Bash', { command: 'gh pr merge 7 --repo o/r --squash' }],
      ['Bash', { command: 'gh pr merge 12 --squash' }],
      ['mcp__github__merge_pull_request', { owner: 'o', repo: 'r', pullNumber: 7 }],
    ])) {
      const r = await call(tool, input);
      assert.equal(r.code, 0, `${JSON.stringify(input)}: ${r.stderr}`);
    }
  });

  it('still fails closed when only gh pr view could tell: a branch name, or an unknown PR', async () => {
    const branch = await call('Bash', { command: 'gh pr merge feat/12-thing --squash' });
    assert.equal(branch.code, 2);
    assert.match(
      branch.stderr,
      /^blocked: D1: couldn't confirm that PR feat\/12-thing targets develop \(HTTP 403/,
    );
    const unknown = await call('Bash', { command: 'gh pr merge 99 --repo o/r --squash' });
    assert.equal(unknown.code, 2);
    assert.match(
      unknown.stderr,
      /^blocked: D1: couldn't confirm that PR 99 targets develop \(HTTP 404/,
    );
  });
});

describe('guard looking up the run to re-run (factory#37)', () => {
  /** @param {string} command */
  const call = (command) =>
    runGuard(
      {
        hook_event_name: 'PreToolUse',
        cwd: repoDir('feature'),
        tool_name: 'Bash',
        tool_input: { command },
      },
      repoDir('feature'),
      { GH_STUB_NO_GRAPHQL: '1' },
    );

  it('works over REST in a cloud session: a CI run re-runs, a release run does not', async () => {
    for (const command of ['gh run rerun 101', 'gh run rerun 101 -R github.com/o/r']) {
      const r = await call(command);
      assert.equal(r.code, 0, `${command}: ${r.stderr}`);
    }
    const release = await call('gh run rerun 100 --repo o/r');
    assert.equal(release.code, 2);
    assert.match(release.stderr, /^blocked: D4: the release workflow runs only after Gate 2/);
  });

  it('says why it cannot tell: no run id, an unreadable repo, half an answer or a 404', async () => {
    for (const [command, why] of /** @type {[string, RegExp][]} */ ([
      ['gh run rerun 101/../101', /a rerun takes one run id/],
      ['gh run rerun 101 -j200', /a rerun takes one run id/],
      ['gh run rerun 101 -R not-a-repo', /a rerun takes one run id/],
      ['gh run rerun 101 -R ghe.example.com/o/r', /a rerun takes one run id/],
      ['gh run rerun 104', /gh didn't give both the workflow's name and its file/],
      ['gh run rerun 105', /gh didn't give both the workflow's name and its file/],
      ['gh run rerun 101 -R other/repo', /HTTP 404/],
    ])) {
      const r = await call(command);
      assert.equal(r.code, 2, command);
      assert.match(r.stderr, /^blocked: D4: couldn't confirm run /, command);
      assert.match(r.stderr, why, command);
    }
  });
});

describe('guard with no checkout to find the repo in', () => {
  it('says so when it blocks a re-run', async () => {
    const dir = repoDir('outside');
    const r = await runGuard(
      { cwd: dir, tool_name: 'Bash', tool_input: { command: 'gh run rerun 101' } },
      dir,
    );
    assert.equal(r.code, 2);
    assert.match(r.stderr, /^blocked: D4: .*not a git repository/);
  });
});

describe('guard time budget for gh lookups: a hook that times out allows the call', () => {
  const where = () => ({
    cwd: repoDir('feature'),
    repo: 'o/r',
    env: { ...process.env, FACTORY_GH_BIN: STUB },
  });

  it('is one budget per guard call: a chain that would outlast it is denied', async () => {
    const slow = { FACTORY_LOOKUP_BUDGET_MS: '2000', GH_STUB_DELAY_MS: '250' };
    for (const [command, rule] of [
      [`${'gh run rerun 101; '.repeat(20)}gh run rerun 100`, 'D4'],
      [`${'gh pr merge 7; '.repeat(20)}gh pr merge 5`, 'D1'],
    ]) {
      const dir = repoDir('feature');
      const r = await runGuard({ cwd: dir, tool_name: 'Bash', tool_input: { command } }, dir, slow);
      assert.equal(r.code, 2, command);
      assert.equal(r.stderr.split(': ')[1], rule, r.stderr);
      assert.match(r.stderr, /no time left for another gh lookup|gh timed out/);
    }
  });

  it('lets an ordinary chain through', async () => {
    const dir = repoDir('feature');
    const command = 'gh pr merge 7 && gh run rerun 101 --failed && gh pr merge 8';
    const r = await runGuard({ cwd: dir, tool_name: 'Bash', tool_input: { command } }, dir);
    assert.equal(r.code, 0, r.stderr);
  });

  it('stops both kinds of lookup once it is spent, and cuts off one that outlasts it', () => {
    let time = 0;
    const left = lookupBudget({}, () => time);
    assert.deepEqual(runWorkflow('101', { ...where(), left }), {
      ok: true,
      value: 'ci\n.github/workflows/ci.yml',
    });
    time = BUDGET_MS - 1;
    assert.deepEqual(runWorkflow('101', { ...where(), left }), {
      ok: false,
      error: 'gh timed out',
    });
    time = BUDGET_MS;
    for (const lookup of [
      runWorkflow('101', { ...where(), left }),
      prBase('7', { ...where(), left }),
      prBase('feat/12-thing', { ...where(), left }),
    ]) {
      assert.equal(lookup.ok, false);
      assert.match(lookup.ok ? '' : lookup.error, /no time left/);
    }
  });

  it('never builds an endpoint from a run id or a repo it cannot read', () => {
    for (const [id, repo, why] of /** @type {[string, string, RegExp][]} */ ([
      ['101/../101', 'o/r', /isn't a run id/],
      ['101', 'ghe.example.com/o/r', /repo couldn't be read/],
      ['101', '{o/r,x}', /repo couldn't be read/],
    ])) {
      const lookup = runWorkflow(id, { ...where(), repo, left: () => 5000 });
      assert.match(lookup.ok ? '' : lookup.error, why, `${id} ${repo}`);
    }
  });

  it('can be shortened from the environment, never lengthened', () => {
    const left = (/** @type {string} */ ms) =>
      lookupBudget({ FACTORY_LOOKUP_BUDGET_MS: ms }, () => 0)();
    assert.equal(left('500'), 500);
    assert.equal(left('60000'), BUDGET_MS);
    assert.equal(left('lots'), BUDGET_MS);
  });
});

describe('guard input handling', () => {
  it('blocks when the hook input is not JSON', async () => {
    const r = await runGuard(/** @type {any} */ ('not json'), repoDir('feature'));
    assert.equal(r.code, 2);
    assert.match(r.stderr, /^blocked: guard: /);
  });

  it('allows a tool call with no input', async () => {
    const r = await runGuard({ tool_name: 'Bash' }, repoDir('feature'));
    assert.equal(r.code, 0, r.stderr);
  });

  it('ignores FACTORY_GUARD-style switches: there is no off switch', async () => {
    const payload = payloadFor(/** @type {Case} */ (cases.find((c) => c.id === 'D2-01'))).payload;
    for (const name of [
      'FACTORY_GUARD',
      'FACTORY_GUARD_OFF',
      'FACTORY_DISABLE_GUARD',
      'CLAUDE_FACTORY_GUARD',
    ]) {
      const r = await runGuard(payload, repoDir('feature'), { [name]: '0' });
      assert.equal(r.code, 2, name);
    }
    const source = readFileSync(GUARD, 'utf8');
    assert.doesNotMatch(
      source,
      /process\.env\.(?!FACTORY_NOW|CLAUDE_PROJECT_DIR)\w*(GUARD|DISABLE|SKIP|BYPASS)/,
    );
  });
});

describe('guard.log', () => {
  it('records each block once, as JSON, with the agent and without secrets', async () => {
    const dir = repoDir('develop');
    const token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    const calls = [
      {
        tool_name: 'Bash',
        tool_input: { command: `GH_TOKEN=${token} gh secret set X --body hunter2-secret` },
      },
      {
        tool_name: 'Bash',
        tool_input: { command: 'git push origin main' },
        agent_type: 'workflow-subagent',
      },
      { tool_name: 'Bash', tool_input: { command: 'git status' } },
    ];
    for (const call of calls)
      await runGuard({ cwd: dir, hook_event_name: 'PreToolUse', ...call }, dir);
    const lines = readFileSync(join(dir, '.factory', 'guard.log'), 'utf8')
      .trim()
      .split('\n');
    assert.equal(lines.length, 2);
    const [first, second] = lines.map((l) => JSON.parse(l));
    assert.equal(first.rule, 'D3');
    assert.equal(first.agent, 'main');
    assert.equal(first.tool, 'Bash');
    assert.ok(!lines[0].includes(token), lines[0]);
    assert.match(first.call, /GH_TOKEN=\[redacted\]/);
    assert.equal(second.rule, 'D2');
    assert.equal(second.agent, 'workflow-subagent');
    assert.ok(Date.parse(first.time) > 0);
  });

  it('logs into the main checkout when the call runs in a subfolder', async () => {
    const dir = repoDir('main');
    await runGuard(
      { cwd: join(dir, 'app'), tool_name: 'Read', tool_input: { file_path: '.env' } },
      join(dir, 'app'),
    );
    const log = readFileSync(join(dir, '.factory', 'guard.log'), 'utf8');
    assert.match(log, /"rule":"D8"/);
  });
});

describe('guard speed', () => {
  it('decides without a gh lookup in under 150 ms (median of 7)', async () => {
    const { cwd, payload } = payloadFor(/** @type {Case} */ (cases.find((c) => c.id === 'D2-21')));
    const times = [];
    for (let k = 0; k < 7; k++) times.push((await runGuard(payload, cwd)).ms);
    times.sort((x, y) => x - y);
    assert.ok(times[3] < 150, `median ${Math.round(times[3])} ms`);
  });

  it('still blocks in good time after a very long argument', async () => {
    const { cwd } = payloadFor(/** @type {Case} */ (cases.find((c) => c.id === 'D8-42')));
    for (const long of [
      '\\'.repeat(200_000),
      '\\.railway\\.app'.repeat(15_000),
      '/ '.repeat(100_000),
      `\\.railway\\.app/${' '.repeat(200_000)}`,
    ]) {
      const command = `cat '${long}a' ~/.railway/config.json`;
      const r = await runGuard({ cwd, tool_name: 'Bash', tool_input: { command } }, cwd);
      assert.equal(r.code, 2, long.slice(0, 20));
      assert.ok(r.ms < 3000, `${long.slice(0, 20)}: ${Math.round(r.ms)} ms`);
    }
  });

  it('decides with a gh lookup in under 1.5 s (median of 5)', async () => {
    const { cwd, payload } = payloadFor(/** @type {Case} */ (cases.find((c) => c.id === 'D1-20')));
    const times = [];
    for (let k = 0; k < 5; k++) times.push((await runGuard(payload, cwd)).ms);
    times.sort((x, y) => x - y);
    assert.ok(times[2] < 1500, `median ${Math.round(times[2])} ms`);
  });
});

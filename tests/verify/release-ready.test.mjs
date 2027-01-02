// @ts-check
// ADR 15: the release PR is ready for review only when it may be merged. Each test runs release-ready.mjs in a real
// checkout, with a GitHub that gives the answers named here.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  SETUP_HEADING,
  boxLine,
  boxesOf,
  describedSha,
  findReleasePr,
  makeDraft,
  verifiedMarker,
  verifiedSha,
} from '../../plugins/factory/scripts/lib/release-pr.mjs';
import { allSteps, selectSteps } from '../../plugins/factory/scripts/lib/checklist.mjs';
import { releaseSteps } from '../../plugins/factory/scripts/lib/setup-record.mjs';
import { cloud, removeClouds } from '../fixtures/gh-rest/cloud.mjs';

const SCRIPTS = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
const STUB = fileURLToPath(new URL('../fixtures/gh-rest/stub.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'factory-release-ready-'));
after(() => {
  removeClouds();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const REPO = 'octo/todo-app';
const SHA = 'a'.repeat(40);
const READY = 'POST /pulls/41/ccr/ready_for_review';
const DRAFT = 'POST /pulls/41/ccr/convert_to_draft';
const PULL = '/pulls/41';

/** @param {string} head @param {Record<string, unknown>} [more] */
const pullAt = (head, more = {}) => ({
  ...{
    number: 41,
    state: 'open',
    draft: true,
    mergeable: true,
    merged_at: null,
    body: verifiedMarker(head),
  },
  base: { ref: 'main', repo: { full_name: REPO } },
  head: { ref: 'develop', sha: head, repo: { full_name: REPO } },
  ...more,
});

/** A workflow's run, and its checks. @param {number} id @param {Record<string, unknown>} [more] */
const run = (id, more = {}) => ({
  ...{ id, check_suite_id: id, workflow_id: 7, event: 'pull_request', head_branch: 'develop' },
  ...{ status: 'completed', conclusion: 'success', path: 'ci.yml', html_url: `https://run/${id}` },
  ...more,
});
/** @param {number} suite @param {Record<string, unknown>} [more] */
const check = (suite, more = {}) => ({
  ...{ name: 'ci', status: 'completed', conclusion: 'success', details_url: `https://ci/${suite}` },
  ...{ check_suite: { id: suite }, app: { id: 1 } },
  ...more,
});
const RUNNING = { status: 'in_progress', conclusion: null };

/**
 * GitHub's answers about a commit's checks.
 * @param {string} sha @param {object[]} checks @param {object[]} runs @param {object[]} [statuses] @param {string} [call]
 */
const checksOn = (sha, checks, runs, statuses = [], call = '') => ({
  [`/commits/${sha}/check-runs${call}`]: {
    total_count: checks.length,
    check_runs: checks.map((c, k) => ({ id: k + 1, ...c })),
  },
  [`/actions/runs${call}`]: { total_count: runs.length, workflow_runs: runs },
  [`/commits/${sha}/status${call}`]: { total_count: statuses.length, statuses },
  '/actions/workflows': { total_count: 1, workflows: [{ id: 7, name: 'ci' }] },
});

const VERSION = (/** @type {string} */ version, more = {}) => JSON.stringify({ version, ...more });
/** @typedef {{ verified: string, head: string, first: string }} Shas */

let count = 0;
/**
 * Runs the command on a product whose develop has these commits, one after the other. Verify checked the first.
 * @param {object} [options]
 * @param {Record<string, string | null>[]} [options.commits] files by path. Null takes one away
 * @param {(at: Shas) => Record<string, unknown>} [options.pull] what differs on the PR
 * @param {(at: Shas) => Record<string, unknown>} [options.answers] what differs in GitHub's answers
 * @param {Record<string, string>} [options.later] a commit that isn't on develop yet, but on the branch `next`
 * @param {string} [options.hook] code that runs at each call of gh, with args, call, pull, save, git and nth
 * @param {string[]} [options.args]
 * @param {boolean} [options.rest] a cloud session, or not
 * @param {boolean | Record<string, any>} [options.ledger]
 */
async function ready({
  commits = [{}],
  later,
  pull,
  answers,
  hook = '',
  args,
  rest = true,
  ledger,
} = {}) {
  count += 1;
  const dir = join(root, String(count));
  const product = join(dir, 'product');
  const origin = join(dir, 'origin.git');
  mkdirSync(join(product, '.factory'), { recursive: true });
  const git = (/** @type {string[]} */ ...a) =>
    execFileSync(
      'git',
      [
        ...['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false'],
        ...a,
      ],
      { cwd: product, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
  git('init', '-q', '--bare', origin);
  git('init', '-q', '-b', 'develop');
  git('remote', 'add', 'origin', origin);
  const shas = commits.map((files, k) => {
    for (const [path, text] of Object.entries({
      ...(k === 0 && { 'package.json': VERSION('0.1.0') }),
      ...files,
    })) {
      const file = join(product, path);
      mkdirSync(dirname(file), { recursive: true });
      if (text === null) rmSync(file);
      else writeFileSync(file, text);
    }
    git('add', '-A', '-f');
    git('commit', '-q', '--allow-empty', '-m', 'x');
    return git('rev-parse', 'HEAD');
  });
  git('push', '-q', 'origin', 'develop');
  if (later) {
    for (const [path, text] of Object.entries(later)) writeFileSync(join(product, path), text);
    git('add', '-A', '-f');
    git('commit', '-q', '-m', 'later');
    git('push', '-q', 'origin', 'HEAD:next');
    git('reset', '-q', '--hard', 'HEAD~1');
  }
  const at = { verified: shas[0], first: shas[0], head: shas[shas.length - 1] };
  const state = {
    ...{ stage: 'verify', product: 'todo-app', repo: REPO, platforms: ['mobile'] },
    ...{ schemaVersion: 1, issues: [], release: null, runs: [], blocked: null },
    gates: { gate1: { pr: 3, state: 'passed', at: '2026-12-15T10:00:00Z' } },
    updatedAt: '2026-12-15T10:00:00Z',
  };
  const ledgerFile = join(product, '.factory', 'ledger.json');
  if (ledger !== false)
    writeFileSync(
      ledgerFile,
      JSON.stringify({ ...state, ...(typeof ledger === 'object' ? ledger : {}) }),
    );
  const shown = pullAt(at.head, { body: verifiedMarker(at.verified), ...pull?.(at) });
  const gh = cloud({
    [PULL]: shown,
    [READY]: null,
    ...checksOn(at.head, [check(11)], [run(11)]),
    ...answers?.(at),
  });
  const wrapper = join(dir, 'gh.mjs');
  writeFileSync(
    wrapper,
    `import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const file = process.env.FACTORY_GH_ANSWERS;
const answers = JSON.parse(readFileSync(file, 'utf8'));
const save = () => writeFileSync(file, JSON.stringify(answers));
const git = (...a) => execFileSync('git', ['--git-dir', ${JSON.stringify(origin)}, ...a]);
const call = args.join(' ');
const nth = readFileSync(process.env.FACTORY_GH_LOG, 'utf8').split('\\n').filter((l) => l === JSON.stringify(args)).length + 1;
const pull = answers['${PULL}'];
const allowed = (path) => path in answers && !answers[path]?.status;
if (call.endsWith('/ccr/ready_for_review') && allowed('${READY}')) { pull.draft = false; save(); }
if (call.endsWith('/ccr/convert_to_draft') && allowed('${DRAFT}')) { pull.draft = true; save(); }
${hook}
const input = args.includes('--input') ? readFileSync(0) : '';
const out = spawnSync(process.execPath, [${JSON.stringify(STUB)}, ...args], { input, encoding: 'utf8' });
process.stdout.write(out.stdout);
process.stderr.write(out.stderr);
process.exitCode = out.status ?? 1;
`,
  );
  const out = await new Promise((resolve) => {
    execFile(
      process.execPath,
      [
        join(SCRIPTS, 'release-ready.mjs'),
        ...(args ?? ['41', '--timeout', '0', '--interval', '0.01']),
      ],
      {
        cwd: product,
        env: {
          ...gh.env,
          FACTORY_DIR: join(product, '.factory'),
          FACTORY_GH_BIN: wrapper,
          FACTORY_GH_REST: rest ? '1' : '0',
        },
      },
      (err, stdout, stderr) => resolve({ status: err ? Number(err.code) : 0, stdout, stderr }),
    );
  });
  const gate =
    ledger === false ? undefined : JSON.parse(readFileSync(ledgerFile, 'utf8')).gates.gate2;
  return {
    ...out,
    at,
    json: JSON.parse(out.stdout || 'null'),
    writes: gh.writes().map(([call]) => call),
    gate: gate && [gate.pr, gate.state],
  };
}

/**
 * Checks an answer that leaves the PR a draft.
 * @param {Awaited<ReturnType<typeof ready>>} got @param {number} status @param {string} state @param {RegExp} [detail]
 */
function held(got, status, state, detail = /./) {
  assert.deepEqual([got.status, got.json?.state], [status, state], got.stdout + got.stderr);
  assert.deepEqual([got.json.ok, got.json.pr], [false, 41]);
  assert.match(got.json.detail, detail);
  assert.deepEqual(got.writes, []);
  assert.equal(got.gate, undefined, 'no gate is recorded');
}
/** @param {Awaited<ReturnType<typeof ready>>} got @param {string[]} [writes] */
function isReady(got, writes = [READY]) {
  assert.deepEqual([got.status, got.json?.state], [0, 'ready'], got.stdout + got.stderr);
  assert.deepEqual([got.json.ok, got.json.pr, got.json.open], [true, 41, []]);
  assert.deepEqual(got.writes, writes);
  assert.deepEqual(got.gate, [41, 'pending']);
}

const PATIENT = ['41', '--timeout', '1', '--interval', '0.01'];
const heading = `## ${SETUP_HEADING}\n`;

describe('release-ready.mjs marks the PR ready', { concurrency: 6 }, () => {
  it('when develop is what Verify checked and its checks passed', async () => {
    isReady(await ready());
  });

  it('on a computer too, where gh does it', async () => {
    const hook = `if (call === 'pr ready 41 --repo ${REPO}') { pull.draft = false; save(); process.exit(0); }`;
    isReady(await ready({ hook, rest: false }), []);
  });

  it('after the version bump, and after no other change', async () => {
    const first = { 'package.json': VERSION('0.1.0', { a: 1 }), 'app.js': 'one\ntwo\nthree\n' };
    const bump = { 'package.json': VERSION('0.2.0', { a: 1 }), 'CHANGELOG.md': 'new' };
    isReady(await ready({ commits: [first, bump] }));
    const modules = '[submodule "s"]\n\tpath = s\n\turl = ./s\n\tignore = all\n';
    const gitlink = `import { onlyBumped } from ${JSON.stringify(new URL('../../plugins/factory/scripts/lib/only-bumped.mjs', import.meta.url).href)};
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }).trim();
git('init', '-q');
writeFileSync('package.json', '{"version":"1"}');
writeFileSync('.gitmodules', ${JSON.stringify(modules)});
git('add', '.');
const shas = ['a', 'b'].map((c) => {
  git('update-index', '--add', '--cacheinfo', '160000,' + c.repeat(40) + ',s');
  git('commit', '-q', '-m', c);
  return git('rev-parse', 'HEAD');
});
console.log(onlyBumped(...shas));`;
    const cwd = mkdtempSync(join(root, 'submodule-'));
    const said = execFileSync(process.execPath, ['--input-type=module', '-e', gitlink], { cwd });
    assert.equal(said.toString().trim(), 'false', 'another commit of a submodule is a change');
    /** @type {Record<string, string | null>[]} */
    const others = [
      { 'app.js': 'four' },
      { 'package.json': VERSION('0.2.0', { a: 2 }) },
      { 'app.js': null, 'CHANGELOG.md': first['app.js'] },
    ];
    for (const more of others)
      held(await ready({ commits: [first, { ...bump, ...more }] }), 1, 'moved', /Verify checked/);
  });

  it('once its checks are there and have finished', async () => {
    const answers = (/** @type {Shas} */ { head }) => ({
      ...checksOn(head, [], []),
      ...checksOn(head, [check(11, RUNNING)], [run(11, RUNNING)], [], '@2'),
      ...checksOn(head, [check(11)], [run(11)], [], '@3'),
    });
    isReady(await ready({ answers, args: PATIENT }));
  });

  it("without checks of its own, once develop's have passed for a while", async () => {
    const push = { event: 'push' };
    const answers = (/** @type {Shas} */ { head }) => checksOn(head, [check(11)], [run(11, push)]);
    isReady(await ready({ answers, args: PATIENT }));
    // Just after it was opened, its own may still come, and may fail.
    held(await ready({ answers }), 1, 'checks', /its own checks haven't begun/);
    const late = (/** @type {Shas} */ { head }) => ({
      ...answers(/** @type {any} */ ({ head })),
      ...checksOn(
        head,
        [check(11), check(12, { conclusion: 'failure' })],
        [run(11, push), run(12)],
        [],
        '@2',
      ),
    });
    held(await ready({ answers: late, args: PATIENT }), 1, 'checks', /ci \(https:\/\/ci\/12\)/);
  });

  it('with the newest round of a check that ran again', async () => {
    const answers = (/** @type {Shas} */ { head }) =>
      checksOn(
        head,
        [check(11, { conclusion: 'cancelled' }), check(12), check(12, { name: 'e2e', conclusion: 'skipped' })], // prettier-ignore
        [run(12), run(11, { conclusion: 'cancelled' })],
        [{ context: 'deploy', state: 'success' }],
      );
    isReady(await ready({ answers }));
  });

  it('with a workflow that was skipped as a whole, or ended as neutral', async () => {
    for (const conclusion of ['skipped', 'neutral']) {
      const runs = [run(11), run(12, { workflow_id: 8, conclusion })];
      const checks = [check(11), check(12, { name: 'x', conclusion: 'skipped' })];
      for (const list of [checks, checks.slice(0, 1)])
        isReady(await ready({ answers: ({ head }) => checksOn(head, list, runs) }));
    }
  });

  it('once GitHub knows whether it can be merged', async () => {
    const hook = `if (call.endsWith('/pulls/41') && nth === 3) { pull.mergeable = true; save(); }`;
    isReady(await ready({ pull: () => ({ mergeable: null }), hook, args: PATIENT }));
  });

  it('and changes nothing when it is ready already', async () => {
    isReady(await ready({ pull: () => ({ draft: false }) }), []);
  });
});

describe('release-ready.mjs keeps it a draft', { concurrency: 6 }, () => {
  it('for a check that failed, is still running, or is missing', async () => {
    /** @type {[object[], object[], object[], RegExp][]} */
    const cases = [
      [[], [], [], /`ci` hasn't passed/],
      [[check(11, { name: 'lint' })], [run(11)], [], /`ci` hasn't passed/],
      [[check(11, { conclusion: 'skipped' })], [run(11)], [], /`ci` hasn't passed/],
      [[check(11, { conclusion: 'neutral' })], [run(11)], [], /`ci` hasn't passed/],
      [[check(11, { conclusion: 'cancelled' })], [run(11)], [], /failed: ci/],
      [[check(11, { conclusion: 'stale' })], [run(11)], [], /failed: ci/],
      [[check(11, { conclusion: null })], [run(11)], [], /failed: ci/],
      [[check(11, RUNNING)], [run(11, RUNNING)], [], /haven't finished: ci/],
      // The run has another job to start, or hasn't started any.
      [[check(11)], [run(11, RUNNING)], [], /haven't finished: workflow ci/],
      [[check(11)], [run(11), run(12, { status: 'queued', conclusion: null })], [], /haven't/],
      [[check(11)], [run(11), run(12, { workflow_id: 8, conclusion: 'startup_failure' })], [], /failed: workflow ci\.yml/], // prettier-ignore
      // The round that counts is the newest, also when it's the one that failed.
      [[check(11), check(12, { conclusion: 'failure' })], [run(11), run(12)], [], /ci\/12/],
      // The run itself says more than the checks that are listed.
      [[check(11), check(11, { name: 'e2e', conclusion: 'skipped' })], [run(11, { conclusion: 'cancelled' })], [], /failed: workflow ci/], // prettier-ignore
      [[check(11)], [run(11, { conclusion: 'failure' })], [], /failed: workflow ci/],
      // One event's pass doesn't hide another's failure.
      [[check(12), check(11, { conclusion: 'failure' })], [run(11, { event: 'push' }), run(12)], [], /ci\/11/], // prettier-ignore
      [[check(11)], [run(11)], [{ context: 'deploy', state: 'pending' }], /finished: deploy/],
      [[check(11)], [run(11)], [{ context: 'deploy', state: 'error' }], /failed: deploy/],
    ];
    await Promise.all(
      cases.map(async ([checks, runs, statuses, detail]) =>
        held(
          await ready({ answers: ({ head }) => checksOn(head, checks, runs, statuses) }),
          1,
          'checks',
          detail,
        ),
      ),
    );
  });

  it('for a failed check on the second page', async () => {
    const many = Array.from({ length: 100 }, (_, k) => check(11, { name: `c${k}` }));
    const checks = [...many, check(11), check(11, { name: 'last', conclusion: 'failure' })];
    const got = await ready({ answers: ({ head }) => checksOn(head, checks, [run(11)]) });
    held(got, 1, 'checks', /failed: last/);
  });

  it('when develop moved, or the body does not say what was checked', async () => {
    held(await ready({ commits: [{}, { 'app.js': '1' }] }), 1, 'moved');
    const evidence = (/** @type {Shas} */ { head }) => `- Staging: x (sha ${head.slice(0, 7)})`;
    for (const body of [
      (/** @type {Shas} */ at) => evidence(at),
      () => null,
      (/** @type {Shas} */ { head }) => `${verifiedMarker(head)}\n${verifiedMarker(SHA)}`,
      (/** @type {Shas} */ { head }) => `<!-- factory:verified sha=${head.slice(0, 7)} -->`,
    ])
      held(await ready({ pull: (at) => ({ body: body(at) }) }), 1, 'moved', /doesn't say/);
  });

  it('when develop or the body changes while it looks', async () => {
    const second = `if (call === 'api repos/${REPO}/pulls/41' && nth === 2)`;
    const moves = `${second} git('update-ref', 'refs/heads/develop', 'refs/heads/next');`;
    held(await ready({ hook: moves, later: { 'app.js': '1' } }), 1, 'moved');
    const edits = `${second} { pull.body += '\\n${heading.trim()}\\n- [ ] mine: wait'; save(); }`;
    held(await ready({ hook: edits }), 3, 'setup', /mine/);
  });

  it('makes it a draft again when it moved in the very moment it was marked', async () => {
    const hook = `if (call.endsWith('/ready_for_review')) { pull.body += '\\n${heading.trim()}\\n- [ ] mine: wait'; save(); }`;
    const got = await ready({ hook, answers: () => ({ [DRAFT]: null }) });
    assert.deepEqual([got.status, got.json.state], [3, 'setup'], got.stdout);
    assert.deepEqual(got.writes, [READY, DRAFT]);
    assert.equal(got.gate, undefined);
  });

  it('for a PR that conflicts with main, or may', async () => {
    const answers = (/** @type {Shas} */ { head }) =>
      checksOn(head, [check(11)], [run(11, { event: 'push' })]);
    const conflict = { pull: () => ({ mergeable: false }), answers, args: PATIENT };
    held(await ready(conflict), 1, 'moved', /main has changes that conflict/);
    for (const mergeable of [null, undefined])
      held(await ready({ pull: () => ({ mergeable }) }), 4, 'unreadable', /hasn't worked out/);
    // main moves while the checks are read.
    for (const [value, state, detail] of /** @type {const} */ ([
      [false, 'moved', /conflict/],
      [null, 'unreadable', /hasn't worked out/],
    ])) {
      const hook = `if (call.endsWith('/pulls/41') && nth === 2) { pull.mergeable = ${value}; save(); }`;
      held(await ready({ hook }), value === null ? 4 : 1, state, detail);
    }
  });

  const MARKS = `call.endsWith('/ready_for_review')`;
  const unreadable = (/** @type {Awaited<ReturnType<typeof ready>>} */ got) => {
    assert.deepEqual([got.status, got.json?.state], [4, 'unreadable'], got.stdout + got.stderr);
    assert.equal(got.gate, undefined);
  };

  it('takes back its mark when it cannot read whether that still holds', async () => {
    const gone = `if (${MARKS}) { (await import('node:fs')).renameSync(${'git("rev-parse", "--absolute-git-dir").toString().trim()'}, process.env.FACTORY_GH_LOG + '.gone'); }`;
    const undone = await ready({ hook: gone, answers: () => ({ [DRAFT]: null }) });
    unreadable(undone);
    assert.deepEqual(undone.writes, [READY, DRAFT]);
    assert.match(undone.json.detail, /develop can't be fetched.*a draft again/);

    const stuck = await ready({ hook: gone });
    unreadable(stuck);
    assert.match(stuck.json.detail, /may be ready for review, so it could be merged/);

    const fails = `if (call.endsWith('/pulls/41') && pull.draft === false) { process.stderr.write('HTTP 502'); process.exit(1); }`;
    const blind = await ready({ hook: fails, answers: () => ({ [DRAFT]: null }) });
    unreadable(blind);
    assert.match(blind.json.detail, /502.*may be ready for review, so it could be merged/);

    // gh on a computer needs no read of its own, so the change is made, though nothing shows it.
    const local = `if (call.startsWith('pr ready')) { pull.draft = call.endsWith('--undo'); save(); appendFileSync(process.env.FACTORY_GH_LOG, JSON.stringify(args) + '\\n'); process.exit(0); }\n${fails}`;
    const back = await ready({ hook: local, rest: false });
    unreadable(back);
    assert.match(back.json.detail, /a draft again/);
  });

  it('takes back its mark when develop moved, or says that it could not', async () => {
    const moves = `if (${MARKS}) git('update-ref', 'refs/heads/develop', 'refs/heads/next');`;
    const later = { 'app.js': '1' };
    const undone = await ready({ hook: moves, later, answers: () => ({ [DRAFT]: null }) });
    assert.deepEqual([undone.status, undone.json.state], [1, 'moved'], undone.stdout);
    assert.deepEqual(undone.writes, [READY, DRAFT]);
    const stuck = await ready({ hook: moves, later });
    assert.deepEqual([stuck.status, stuck.json.state], [1, 'moved'], stuck.stdout);
    assert.match(stuck.json.detail, /may be ready for review/);
  });

  it('gives up, with a draft, when the PR changes each time it is marked', async () => {
    const hook = `if (${MARKS}) { if (nth > 20) process.exit(1); pull.body += ' .'; save(); }`;
    const got = await ready({ hook, answers: () => ({ [DRAFT]: null }) });
    unreadable(got);
    assert.match(got.json.detail, /keeps changing/);
    assert.ok(got.writes.length <= 12, got.writes.join());
    assert.equal(got.writes.at(-1), DRAFT);
  });

  it('says that an open PR is ready for review when develop cannot be fetched', async () => {
    const hook = `if (call.endsWith('/pulls/41') && nth === 1) (await import('node:fs')).renameSync(git('rev-parse', '--absolute-git-dir').toString().trim(), process.env.FACTORY_GH_LOG + '.gone');`;
    const got = await ready({ hook, pull: () => ({ draft: false }) });
    held(got, 4, 'unreadable', /can't be fetched.*isn't a draft, so it could be merged/);
  });

  it('for a PR that is no longer open, or is no release PR', async () => {
    const repo = { full_name: REPO };
    /** @type {[Record<string, unknown>, RegExp][]} */
    const cases = [
      [{ state: 'closed' }, /is closed/],
      [{ state: 'closed', merged_at: '2026-12-20T10:00:00Z' }, /was merged/],
      [{ base: { ref: 'develop', repo } }, /isn't a release PR/],
      [{ head: { ref: 'fix/1-x', sha: SHA, repo } }, /isn't a release PR/],
      [{ head: { ref: 'develop', sha: SHA, repo: { full_name: 'x/y' } } }, /isn't a release PR/],
      [{ head: { ref: 'develop', sha: SHA, repo: null } }, /isn't a release PR/],
      [{ draft: undefined }, /can't be read/],
      [{ head: { ref: 'develop', sha: SHA, repo } }, /GitHub shows PR #41 at aaaaaaa/],
    ];
    await Promise.all(
      cases.map(async ([pull, detail]) =>
        held(await ready({ pull: () => pull }), 4, 'unreadable', detail),
      ),
    );
  });

  it('when something cannot be read, after trying again', async () => {
    const bad = { status: 502, body: { message: 'Bad Gateway' } };
    for (const path of [PULL, '/actions/runs'])
      held(await ready({ answers: () => ({ [path]: bad }) }), 4, 'unreadable', /502/);
    const gone = (/** @type {Shas} */ _) => ({ body: verifiedMarker(SHA) });
    held(await ready({ pull: gone }), 4, 'unreadable', /doesn't have aaaaaaa/);
    // Once is no reason to give up.
    const hook = `if (nth === 1 && call.endsWith('/pulls/41')) { process.stderr.write('HTTP 502'); process.exit(1); }`;
    const once = hook.replace(
      '{ ',
      "{ appendFileSync(process.env.FACTORY_GH_LOG, JSON.stringify(args) + '\\n'); ",
    );
    isReady(await ready({ hook: once }));
  });

  it('without a ledger, which says what the product is', async () => {
    held(await ready({ ledger: false }), 4, 'unreadable', /no factory ledger/);
  });

  it('says so when it is ready for review all the same', async () => {
    const got = await ready({ commits: [{}, { a: '1' }], pull: () => ({ draft: false }) });
    held(got, 1, 'moved', /isn't a draft, so it could be merged/);
  });

  it("asks for the button when GitHub won't do it from here", async () => {
    const refused = { status: 404, body: { message: 'Not Found' } };
    for (const rest of [true, false]) {
      const got = await ready({
        rest,
        answers: () => ({ [READY]: refused }),
      });
      assert.deepEqual([got.status, got.json.state, got.json.ok], [5, 'press', false], got.stdout);
      assert.match(got.json.detail, /press "Ready for review"/);
      assert.deepEqual(got.gate, [41, 'pending']);
    }
  });

  it('refuses a call that it does not understand', async () => {
    for (const args of [[], ['x'], ['41', '42'], ['41', '--timeout', 'x'], ['41', '--repo', 'o/r']])
      assert.equal((await ready({ args })).status, 2);
  });
});

// ---- The setup

const MOBILE = { id: 'com.example.app', stores: ['ios'], expoProject: '', ascApp: '' };
const EXPO = '0123abcd-0000-4000-8000-0123456789ab';
/** @param {Record<string, string>} [mobile] */
const settings = (mobile) =>
  JSON.stringify({
    ...{
      schemaVersion: 1,
      owner: 'octo',
      name: 'todo-app',
      factoryRepo: 'octo/factory',
      platforms: ['mobile'],
    },
    mobile: { ...MOBILE, expoProject: EXPO, ...mobile },
  });
const iosSteps = releaseSteps(
  selectSteps(allSteps(), {
    ...{ scope: 'product', platforms: ['mobile'], stores: ['ios'] },
    values: { repo: REPO, name: 'todo-app', pluginRoot: '/p' },
  }),
);
/** A record with these steps waiting, and the rest done. @param {Record<string, string | undefined>} [states] */
const record = (states = {}) =>
  JSON.stringify({
    steps: Object.fromEntries(
      iosSteps
        .map(({ id }) => [id, id in states ? states[id] : 'confirmed'])
        .filter(([, state]) => state),
    ),
  });
const waitsForApple = iosSteps.find((s) => s.waitsFor)?.id ?? '';
/** What needs the step that waits, directly or not: those wait with it. */
const waiting = iosSteps
  .filter(function needs(/** @type {any} */ s) {
    if (s.id === waitsForApple) return true;
    return (s.needs ?? []).some((/** @type {string} */ id) =>
      needs(iosSteps.find((o) => o.id === id) ?? {}),
    );
  })
  .map((s) => s.id);
const WAITING = record(Object.fromEntries(waiting.map((id) => [id, 'waiting'])));
/** GitHub's answers about the spec PR that approved a cycle. */
const approved = (cycle = 'v1') => ({
  '/pulls/3': {
    ...pullAt(SHA),
    ...{ number: 3, state: 'closed', merged_at: 'x', merge_commit_sha: SHA },
  },
  '/pulls/3/files': [{ filename: `spec/cycles/${cycle}/approval.json`, status: 'added' }],
  [`/contents/spec/cycles/${cycle}/approval.json`]: {
    content: Buffer.from(JSON.stringify({ cycle, issues: [5], buildBudget: 40 })).toString(
      'base64',
    ),
  },
});

/** @param {{ files?: Record<string, string>, body?: string, cycle?: string, answers?: Record<string, unknown> }} [options] */
const withSetup = ({ files = {}, body = '', cycle, answers = {} } = {}) =>
  ready({
    commits: [
      {
        '.factory/product.json': settings({ ascApp: '123' }),
        'spec/cycles/v1/setup.json': WAITING,
        ...files,
      },
    ],
    pull: ({ head }) => ({ body: `${verifiedMarker(head)}\n${body}` }),
    answers: () => ({ ...approved(cycle), ...answers }),
  });
const boxes = (ticked = true, ids = waiting) =>
  `${heading}${ids.map((id) => boxLine({ id, text: 'see to it', ticked })).join('\n')}\n`;

describe('release-ready.mjs and the setup', { concurrency: 6 }, () => {
  it('has steps to test with', () => {
    assert.ok(waiting.length >= 2, waiting.join());
    assert.ok(waiting.includes('apple-app'), 'the one that gives a value waits too');
  });

  it('waits for each box, and says what its step is', async () => {
    const got = await withSetup({ body: boxes(false) });
    held(got, 3, 'setup', /its box isn't ticked/);
    assert.deepEqual(
      got.json.open.map((/** @type {any} */ s) => s.id),
      waiting,
    );
    const app = got.json.open.find((/** @type {any} */ s) => s.id === 'apple-app');
    assert.equal(app.gives, 'mobile.ascApp');
    assert.ok(app.waitsFor && app.do && app.link && app.see);
    assert.doesNotMatch(JSON.stringify(app), /\{\{/);
    isReady(await withSetup({ body: boxes() }));
    isReady(await withSetup({ body: boxes().replaceAll('[x]', '[X]').replaceAll('\n', '\r\n') }));
  });

  it('needs every box that the record has a step for, where it belongs', async () => {
    const [first, ...rest] = waiting;
    const line = boxLine({ id: first, text: 'done', ticked: true });
    for (const body of [
      '',
      boxes(true, rest),
      `${boxes(true, rest)}\n## What ships\n${line}\n`,
      `${boxes(true, rest)}<!--\n${line}\n-->\n`,
      `${boxes(true, rest)}\`\`\`\n${line}\n\`\`\`\n`,
    ]) {
      const got = await withSetup({ body });
      held(got, 3, 'setup', /has no box under/);
      assert.equal(got.json.open[0].id, first);
    }
    const twice = await withSetup({ body: `${boxes()}${line.replace('[x]', '[ ]')}\n` });
    held(twice, 3, 'setup');
    assert.equal(twice.json.open.length, 1);
  });

  it('counts a step that gives a value only with the value on develop', async () => {
    const files = { '.factory/product.json': settings() };
    const got = await withSetup({ files, body: boxes() });
    held(got, 3, 'setup', /apple-app \(.*product\.json has no number from Apple/);
    assert.equal(got.json.open.length, 1);
    const wrong = { '.factory/product.json': settings({ ascApp: 'abc' }) };
    held(await withSetup({ files: wrong, body: boxes() }), 4, 'unreadable', /ascApp must be/);
    // One that was confirmed at Gate 1, with its value gone since. No box of the body is about it.
    const gone = { '.factory/product.json': settings({ ascApp: '1', expoProject: 'x' }) };
    held(await withSetup({ files: gone, body: boxes() }), 3, 'setup', /expo-project/);
  });

  it('holds for a step that the record lacks, and stops at one that it cannot use', async () => {
    const files = { 'spec/cycles/v1/setup.json': record({ 'expo-token': undefined }) };
    held(await withSetup({ files }), 3, 'setup', /expo-token/);
    for (const text of ['', '{', '{"steps":[]}', record({ 'expo-token': 'done' })])
      held(
        await withSetup({ files: { 'spec/cycles/v1/setup.json': text }, body: boxes() }),
        ...[4, 'unreadable', /setup\.json/],
      );
  });

  it("goes by this cycle's record, and not by an earlier one's", async () => {
    const done = { 'spec/cycles/due-dates/setup.json': record() };
    isReady(await withSetup({ files: done, cycle: 'due-dates' }));
    // Its spec PR recorded none: the product was released before there were any.
    isReady(await withSetup({ cycle: 'due-dates' }));
    const now = { 'spec/cycles/due-dates/setup.json': WAITING };
    held(
      await withSetup({
        files: { ...now, 'spec/cycles/v1/setup.json': record() },
        cycle: 'due-dates',
      }),
      ...[3, 'setup'],
    );
    const unread = { '/pulls/3/files': [{ filename: 'README.md', status: 'added' }] };
    held(
      await withSetup({ answers: { ...unread, '/contents/spec/cycles': [] } }),
      4,
      'unreadable',
      /no approval file/,
    );
  });

  it('holds for a box of their own, also on a product without a record', async () => {
    const body = (/** @type {string} */ text) => ({
      pull: (/** @type {Shas} */ { head }) => ({
        body: `${verifiedMarker(head)}\n${heading}${text}`,
      }),
    });
    held(await ready(body('- [ ] Ask Ana first')), 3, 'setup', /"Ask Ana first" isn't ticked/);
    isReady(await ready(body('- [x] Ask Ana first')));
  });
});

// ---- Without a run of the command

describe('the body of a release PR', () => {
  it('has a marker that only one commit can be in', () => {
    assert.equal(verifiedSha(`x\r\n${verifiedMarker(SHA)}\r\n`), SHA);
    assert.equal(verifiedSha(`${verifiedMarker(SHA)}${verifiedMarker(SHA)}`), SHA);
    assert.equal(verifiedSha(`${verifiedMarker(SHA)}<!-- factory:verified sha=x -->`), '');
    assert.throws(() => verifiedMarker('abc1234'), /whole commit/);
  });

  it('describes a commit by its line of evidence only when it is from before the marker', () => {
    const old = `## Evidence\n- Staging: x (sha ${SHA.slice(0, 7)})\r\n`;
    assert.equal(describedSha({ body: old }), SHA.slice(0, 7));
    assert.equal(describedSha({ body: old, isDraft: true }), '');
    const other = verifiedMarker('b'.repeat(40));
    assert.equal(describedSha({ body: `${old}${other}` }), 'b'.repeat(40));
    assert.equal(describedSha({ body: `${old}${other}`, isDraft: true }), 'b'.repeat(40));
  });

  it('reads the boxes as they are written', () => {
    for (const ticked of [true, false])
      assert.deepEqual(
        boxesOf(`${heading}\n${boxLine({ id: 'apple-app', text: 'send:\n it', ticked })}`),
        [{ id: 'apple-app', ticked, text: 'apple-app: send: it' }],
      );
    assert.throws(() => boxLine({ id: 'Not an id', text: '' }), /isn't a step's id/);
  });

  it('reads them after an edit by hand, and takes nothing unclear for a tick', () => {
    const read = (/** @type {string} */ text) =>
      boxesOf(text).map((b) => `${b.ticked ? '+' : '-'}${b.id}`);
    assert.deepEqual(
      read(
        `- [x] before: a\n### before you can merge ##\n* [X] a: b\r\n  1. [x] c : d\r- [ x ] e: f\n- [] g: h\n- [x] Words here\n#### Apple\n- [ ] i:\n### Next\n- [ ] no: j`,
      ),
      ['+a', '+c', '-e', '-g', '+null', '-i'],
    );
    assert.deepEqual(read(`${heading}<!-- - [x] a: b`), []);
  });
});

describe('a body that is unclear', () => {
  const read = (/** @type {string} */ text) =>
    boxesOf(text).map((b) => `${b.ticked ? '+' : '-'}${b.id}`);
  const both = '- [x] a: b\n- [ ] c: d';

  it('has its boxes after code that looks like a comment or a fence', () => {
    for (const before of [
      '- a title with `<!--` in it',
      'a <!-- that nothing ends',
      '<!-- one line -->',
      '<!--\ntwo lines -->',
      '```md\n```js\nx\n```',
      '````md\n```js\nx\n```\n````',
      '~~~\n```\n~~~',
      'a ```code``` in a line',
    ]) {
      assert.deepEqual(read(`${before}\n\n${heading}${both}`), ['+a', '-c'], before);
      assert.deepEqual(read(`${heading}${before}\n${both}`), ['+a', '-c'], before);
    }
  });

  it('has them under each way to write the heading', () => {
    for (const title of [
      `## **${SETUP_HEADING}**`,
      `**${SETUP_HEADING}**`,
      `${SETUP_HEADING}\n---`,
      `${SETUP_HEADING}\n===\n## More`,
      `## __${SETUP_HEADING}:__ ##`,
    ]) {
      assert.deepEqual(read(`${title}\n${both}\n# Next\n- [ ] no: x`), ['+a', '-c'], title);
    }
  });

  it('counts a tick only where GitHub shows a box, and an open box everywhere', () => {
    for (const [from, to] of [
      ['    ', ''],
      ['\t', ''],
      ['```\n', '\n```'],
      ['<!--\n', '\n-->'],
      ['- <!--\n  ', '\n  -->'],
    ]) {
      assert.deepEqual(read(`${heading}\n${from}- [x] a: b${to}`), [], from);
      assert.deepEqual(read(`${heading}\n${from}- [ ] a: b${to}`), ['-a'], from);
    }
    // A line of code that looks like a heading doesn't end the part.
    assert.deepEqual(read(`${heading}\`\`\`\n# x\n\`\`\`\n${both}`), ['+a', '-c']);
  });
});

describe('finding the release PR, and making it a draft', () => {
  const inCloud = (
    /** @type {Record<string, unknown>} */ answers,
    /** @type {() => unknown} */ act,
  ) => {
    const gh = cloud(answers);
    const before = { ...process.env };
    Object.assign(process.env, gh.env);
    try {
      return { result: act(), writes: gh.writes().map(([call]) => call) };
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
      Object.assign(process.env, before);
    }
  };

  it('finds the open one only', () => {
    const find = (/** @type {unknown} */ list) =>
      /** @type {any} */ (inCloud({ '/pulls': list }, () => findReleasePr(REPO)).result);
    assert.equal(find([]), null);
    assert.equal(find([pullAt(SHA)]).number, 41);
    const fork = { head: { ref: 'develop', sha: SHA, repo: { full_name: 'x/y' } } };
    assert.equal(find([pullAt(SHA, fork)]), null);
    assert.throws(() => find({}), /can't be read/);
    assert.throws(() => find({ status: 502, body: { message: 'x' } }), /502/);
  });

  it('makes a change only when one is needed, and fails when it is still ready', () => {
    const open = pullAt(SHA, { draft: false });
    const undo = (/** @type {Record<string, unknown>} */ answers) =>
      inCloud(answers, () => makeDraft(REPO, 41));
    assert.deepEqual(undo({ [PULL]: pullAt(SHA) }), { result: false, writes: [] });
    assert.deepEqual(undo({ [PULL]: { ...open, state: 'closed' } }), { result: false, writes: [] });
    assert.deepEqual(undo({ [PULL]: open, [`${PULL}@3`]: pullAt(SHA), [DRAFT]: null }), {
      ...{ result: true, writes: [DRAFT] },
    });
    assert.throws(() => undo({ [PULL]: open }), /couldn't be made a draft/);
  });
});

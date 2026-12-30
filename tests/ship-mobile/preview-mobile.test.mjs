// @ts-check
// Cycle 3, R2: whether a commit's mobile preview passed. The logs are the real ones that both device
// jobs of plugin-ci wrote (tests/fixtures/mobile), with the names replaced.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readJobLog } from '../../plugins/factory/scripts/preview-mobile.mjs';

const at = (/** @type {string} */ path) => fileURLToPath(new URL(path, import.meta.url));
const CLI = at('../../plugins/factory/scripts/preview-mobile.mjs');
const STUB = at('./gh-preview-stub.mjs');
const read = (/** @type {string} */ name) => readFileSync(at(`../fixtures/mobile/${name}`), 'utf8');
const LOGS = { android: read('preview-android.txt'), ios: read('preview-ios.txt') };
/** The commit the recorded app reported. */
const SHA = '6283232e672c49ea511bf6852bcfc96c0accbe97';
const URL_ = 'https://github.com/octo/demo/actions/runs/7';
const RUN = {
  ...{ id: 7, run_number: 3, head_sha: SHA, html_url: URL_ },
  ...{ status: 'completed', conclusion: 'success' },
};
const FLOWS = ['ios', 'android'].map((platform) => ({
  ...{ platform, name: 'home', ok: true, screens: ['home'], errors: 0 },
}));
const settings = (/** @type {string[]} */ stores) =>
  JSON.stringify({
    ...{ name: 'demo', owner: 'octo', factoryRepo: 'octo/factory', platforms: ['mobile'] },
    mobile: { id: 'com.example.player', stores, expoProject: '', ascApp: '' },
  });
/** @param {Record<string, string>} [over] conclusions that aren't success */
const jobs = (over = {}) =>
  ['build-ios', 'ios', 'build-android', 'android'].map((name, k) => ({
    ...{ id: k + 1, name, conclusion: over[name] ?? 'success' },
  }));

const dir = mkdtempSync(join(tmpdir(), 'preview-mobile-'));
after(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;

/**
 * Runs the command against a made-up GitHub.
 * @param {Record<string, unknown>} [over]
 * @param {string[]} [args]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<{ status: number | null, json: any, stderr: string, calls: string[] }>}
 */
function ask(over = {}, args = [], env = {}) {
  const file = join(dir, `${count++}.json`);
  const state = {
    ...{ runs: [[RUN]], jobs: jobs(), settings: settings(['ios', 'android']), calls: [] },
    develop: SHA,
    logs: { 2: LOGS.ios, 4: LOGS.android },
    ...over,
  };
  writeFileSync(file, JSON.stringify(state));
  const child = spawn(
    process.execPath,
    [CLI, '--sha', SHA, '--repo', 'octo/demo', '--interval', '0.01', '--timeout', '20', ...args],
    { env: { ...process.env, FACTORY_GH_BIN: STUB, PREVIEW_STATE: file, ...env } },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  return new Promise((resolve) =>
    child.on('close', (status) =>
      resolve({
        ...{ status, stderr, json: stdout ? JSON.parse(stdout) : null },
        calls: JSON.parse(readFileSync(file, 'utf8')).calls,
      }),
    ),
  );
}

/** A log with its result line changed. @param {string} log @param {(line: string) => string} change */
const edit = (log, change) => log.replace(/^\S+Z factory:preview .*$/m, change);
const result = (/** @type {object} */ report) => () =>
  `2026-12-30T11:00:00.0000000Z factory:preview ${JSON.stringify(report)}`;

describe('preview-mobile', { concurrency: 4 }, () => {
  it('is ready when both apps ran as this commit and every flow passed', async () => {
    const { status, json, calls } = await ask();
    assert.deepEqual(json, {
      ...{ kind: 'run', url: URL_, sha: SHA, ready: true },
      ...{ detail: '2 flows passed on ios and android', flows: FLOWS },
    });
    assert.equal(status, 0);
    assert.ok(
      calls.every((c) => c.startsWith('api repos/octo/demo/') && !c.includes('artifact')),
      calls.join('\n'),
    );
    assert.ok(calls.some((c) => c.includes(`product.json?ref=${SHA}`)));
  });

  it('works in a cloud session', async () => {
    const { status, calls } = await ask({}, [], {
      CLAUDE_CODE_REMOTE: 'true',
      FACTORY_GH_REST: '1',
    });
    assert.equal(status, 0);
    assert.ok(calls.every((c) => /^api repos\//.test(c)));
  });

  it('waits for the newest run of the commit', async () => {
    const running = { ...RUN, status: 'in_progress', conclusion: null };
    const older = { ...RUN, id: 5, run_number: 2, conclusion: 'failure' };
    const other = { ...RUN, id: 9, run_number: 9, head_sha: 'b'.repeat(40) };
    const { status, stderr } = await ask({
      runs: [[], [older, running], [other, older, RUN]],
    });
    assert.equal(status, 0);
    assert.match(stderr, /no run yet[^]*the run is in progress/);
  });

  it('asks only about the stores in the settings', async () => {
    const one = await ask({
      settings: settings(['android']),
      jobs: jobs({ 'build-ios': 'skipped', ios: 'skipped' }),
    });
    assert.deepEqual([one.status, one.json.flows], [0, [FLOWS[1]]]);
  });

  it("keeps the count of the app's errors, which Verify judges", async () => {
    const flow = { ...FLOWS[0], errors: 2 };
    const ios = edit(LOGS.ios, result({ platform: 'ios', sha: SHA, flows: [flow] }));
    const { status, json } = await ask({ logs: { 2: ios, 4: LOGS.android } });
    assert.deepEqual([status, json.flows[0].errors], [0, 2]);
  });

  const failed = { ...RUN, conclusion: 'failure' };
  const crashed = { platform: 'ios', sha: '', flows: [{ ...FLOWS[0], ok: false }] };
  /** @type {[string, Record<string, unknown>, RegExp][]} */
  const cases = [
    [
      'the build failed',
      { runs: [[failed]], jobs: jobs({ 'build-ios': 'failure', ios: 'skipped' }) },
      /^ios: the build ended as failure$/,
    ],
    [
      'the run was cancelled',
      { runs: [[{ ...RUN, conclusion: 'cancelled' }]], jobs: jobs({ android: 'cancelled' }) },
      /^android: its job was cancelled$/,
    ],
    [
      'the app crashed at start',
      {
        runs: [[failed]],
        jobs: jobs({ ios: 'failure' }),
        logs: { 2: edit(LOGS.ios, result(crashed)), 4: LOGS.android },
      },
      /^ios: the flow home failed; ios: the app didn't say which commit it is$/,
    ],
    [
      'the job failed though its flows passed',
      { runs: [[failed]], jobs: jobs({ ios: 'failure' }) },
      /^ios: its job ended as failure$/,
    ],
    ['the run failed though its jobs passed', { runs: [[failed]] }, /^the run ended as failure$/],
    [
      'the app is of another commit',
      {
        logs: {
          2: edit(LOGS.ios, (l) => l.replace(SHA, 'c'.repeat(40))),
          4: LOGS.android,
        },
      },
      /^ios: the app that ran was ccccccc, not this commit$/,
    ],
    ['a store has no job', { jobs: jobs().slice(0, 2) }, /^android: the app was never run$/],
    [
      "a store's job was skipped",
      { jobs: jobs({ ios: 'skipped' }) },
      /^ios: the app was never run$/,
    ],
    [
      'a store has no flow',
      {
        logs: {
          2: LOGS.ios,
          4: edit(LOGS.android, result({ platform: 'android', sha: SHA, flows: [] })),
        },
      },
      /^android: no flow ran$/,
    ],
    [
      'a log has no result',
      { logs: { 2: edit(LOGS.ios, () => ''), 4: LOGS.android } },
      /^ios: its log has no result$/,
    ],
    [
      'a log has two',
      { logs: { 2: edit(LOGS.ios, (l) => `${l}\n${l}`), 4: LOGS.android } },
      /^ios: its log has 2 results, not one$/,
    ],
    [
      "a result is the other platform's",
      { logs: { 2: LOGS.android, 4: LOGS.android } },
      /^ios: the result in its log isn't valid$/,
    ],
    [
      "the settings can't be used",
      { settings: '{}' },
      /^\.factory\/product\.json: name is missing$/,
    ],
    [
      "the settings aren't a mobile product's",
      { settings: JSON.stringify({ name: 'a', owner: 'b', factoryRepo: 'c', platforms: ['web'] }) },
      /has no mobile settings$/,
    ],
  ];
  for (const [name, state, detail] of cases) {
    it(`isn't ready when ${name}`, async () => {
      const { status, json } = await ask(state);
      assert.equal(status, 1);
      assert.equal(json.ready, false);
      assert.match(json.detail, detail);
    });
  }

  it("isn't ready when the run doesn't finish, or there is none, in time", async () => {
    const queued = { ...RUN, status: 'queued', conclusion: null };
    const slow = await ask({ runs: [[queued]] }, ['--timeout', '0']);
    assert.deepEqual([slow.status, slow.json.url], [1, URL_]);
    assert.match(slow.json.detail, /^gave up after 0 min: the run is queued$/);
    const none = await ask({ runs: [[]] }, ['--timeout', '0']);
    assert.deepEqual([none.status, none.json.url], [1, '']);
    assert.match(none.json.detail, /has no run for this commit/);
  });

  it("outlasts a short outage, and exits 4 when GitHub can't be read", async () => {
    assert.equal((await ask({ fail: { '/logs': 2, 'runs?': 1 } })).status, 0);
    for (const what of ['runs?', '/jobs?', '/logs', 'product.json']) {
      const { status, json, stderr } = await ask({ fail: { [what]: 99 } });
      assert.deepEqual([status, json], [4, null], what);
      assert.match(stderr, /HTTP 502/);
    }
    // The run is there and its log isn't: that's an answer, with the run's address.
    const { status, json } = await ask({ logs: {} });
    assert.deepEqual([status, json.url], [1, URL_]);
    assert.match(json.detail, /doesn't have the run's log/);
  });

  describe('a job that GitHub never started', () => {
    const NOTE = 'The job was not acquired by Runner of type hosted even after multiple attempts';
    const stopped = { ...RUN, conclusion: 'cancelled' };
    const none = jobs({ 'build-ios': 'cancelled', ios: 'skipped' }).map((j) =>
      j.name === 'build-ios' ? { ...j, steps: [] } : j,
    );
    const reruns = (/** @type {string[]} */ calls) =>
      calls.filter((c) => c === 'api -X POST repos/octo/demo/actions/runs/7/rerun-failed-jobs');

    it('is started again until there is a machine', async () => {
      const runs = [[stopped], [stopped], [RUN]];
      const { status, json, calls } = await ask({
        runs,
        attempts: [none, none, jobs()],
        notes: [NOTE],
      });
      assert.equal(status, 0, JSON.stringify(json));
      assert.equal(reruns(calls).length, 2);
    });

    it('gives up after three more tries, and says that GitHub had no machine', async () => {
      const { json, calls } = await ask({ runs: [[stopped]], attempts: [none], notes: [NOTE] });
      assert.equal(json.cause, 'machine');
      assert.match(
        json.detail,
        /^ios: its job never started: GitHub had no machine free \(after 3 more tries\)$/,
      );
      assert.equal(reruns(calls).length, 3);
    });

    it("isn't started again for another reason, which it gives, or when GitHub refuses", async () => {
      const why = 'The job was not started because your spending limit needs to be increased.';
      const paid = await ask({ runs: [[stopped]], jobs: none, notes: [why] });
      assert.equal(paid.json.detail, `ios: its job never started: ${why}`);
      assert.equal(paid.json.cause, undefined);
      assert.equal(reruns(paid.calls).length, 0);
      const byHand = await ask({ runs: [[stopped]], jobs: none });
      assert.equal(byHand.json.detail, 'ios: the build ended as cancelled');
      assert.equal(reruns(byHand.calls).length, 0);
      const refused = await ask({ runs: [[stopped]], jobs: none, notes: [NOTE], refuse: true });
      assert.deepEqual([refused.status, refused.json.cause], [1, undefined]);
      assert.match(refused.json.detail, /may not start its failed jobs again .*HTTP 403/);
      const unknown = await ask({ runs: [[stopped]], jobs: none, notes: [NOTE], develop: null });
      assert.equal(unknown.status, 4);
      assert.equal(reruns(unknown.calls).length, 0);
    });

    it("doesn't hide what the other phone showed", async () => {
      const broken = none.map((j) =>
        j.name === 'build-android' ? { ...j, conclusion: 'failure' } : j,
      );
      const build = await ask({ runs: [[stopped]], jobs: broken, notes: [NOTE] });
      assert.equal(build.json.cause, undefined);
      assert.match(build.json.detail, /no machine free; android: the build ended as failure/);
      assert.equal(reruns(build.calls).length, 0);
      const flows = [{ ...FLOWS[0], platform: 'android', ok: false }];
      const failed = none.map((j) => (j.name === 'android' ? { ...j, conclusion: 'failure' } : j));
      const line = result({ platform: 'android', sha: SHA, flows });
      const logs = { 4: edit(LOGS.android, line) };
      const flow = await ask({ runs: [[stopped]], jobs: failed, logs, notes: [NOTE] });
      assert.equal(flow.json.cause, 'flows', flow.json.detail);
    });

    it('says that develop moved on instead, for a commit that nobody needs any more', async () => {
      const over = { runs: [[stopped]], jobs: none, notes: [NOTE], develop: 'b'.repeat(40) };
      const { json, calls } = await ask(over);
      assert.deepEqual([json.cause, json.detail], ['moved', 'develop has a newer commit']);
      assert.equal(reruns(calls).length, 0);
    });
  });

  it("says when only the app's flows failed, also when it crashed at the start", async () => {
    const failing = { ...RUN, conclusion: 'failure' };
    const flows = [{ ...FLOWS[0], ok: false }];
    const with_ = (/** @type {string | null} */ sha, /** @type {string} */ second = 'success') =>
      ask({
        runs: [[failing]],
        jobs: jobs({ ios: 'failure', android: second }),
        logs: {
          2: edit(LOGS.ios, result({ platform: 'ios', sha: sha ?? '', flows })),
          4: LOGS.android,
        },
      });
    assert.equal((await with_(SHA)).json.cause, 'flows');
    assert.equal((await with_(null)).json.cause, 'flows');
    assert.equal((await with_('c'.repeat(40))).json.cause, undefined);
    assert.equal((await with_(SHA, 'cancelled')).json.cause, undefined);
  });

  it('refuses a short or missing sha and bad options', async () => {
    for (const args of [
      ['--sha', 'abc1234'],
      ['--repo', 'x'],
      ['--timeout', 'soon'],
      ['--url', 'x'],
    ])
      assert.equal((await ask({}, args)).status, 2, args.join(' '));
  });

  it('takes only a whole, valid result line', () => {
    const base = { platform: 'ios', sha: SHA, flows: [FLOWS[0]] };
    const log = (/** @type {object} */ report) => result(report)();
    assert.deepEqual(readJobLog(log(base), 'ios', SHA), { flows: [FLOWS[0]], problems: [] });
    assert.equal(readJobLog(`${log(base)}\r\n`, 'ios', SHA).problems.length, 0);
    for (const bad of [
      { ...base, sha: 1 },
      { ...base, flows: {} },
      { ...base, flows: [null] },
      { ...base, flows: [{ ...FLOWS[0], ok: 'yes' }] },
      { ...base, flows: [{ ...FLOWS[0], errors: -1 }] },
      { ...base, flows: [{ ...FLOWS[0], screens: [1] }] },
      { ...base, flows: [FLOWS[1]] },
    ])
      assert.match(readJobLog(log(bad), 'ios', SHA).problems[0], /isn't valid/);
    for (const text of ['factory:preview {', 'factory:preview null'])
      assert.match(readJobLog(text, 'ios', SHA).problems[0], /isn't valid/);
    assert.match(readJobLog(`echo ${log(base)}`, 'ios', SHA).problems[0], /no result/);
  });

  it('looks for the jobs and the workflow by the names the template gives them', () => {
    const file = '../../plugins/factory/templates/mobile/.github/workflows/mobile-preview.yml';
    const [, workflow] = readFileSync(at(file), 'utf8').split(/^jobs:$/m);
    const names = [...workflow.matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]);
    assert.deepEqual(names, ['build-android', 'android', 'build-ios', 'ios']);
    assert.doesNotMatch(workflow, /^ {4}name:/m);
  });
});

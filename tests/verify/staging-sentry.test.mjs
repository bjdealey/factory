// @ts-check
// #45: Verify's own Sentry check, lib/staging-sentry.mjs, against a stub gh.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GitHubUnavailableError } from '../../plugins/factory/scripts/lib/gh.mjs';
import { cloud, removeClouds } from '../fixtures/gh-rest/cloud.mjs';
import {
  checkMobileSentry,
  checkSentry,
  TIMEOUT_MS,
} from '../../plugins/factory/scripts/lib/staging-sentry.mjs';

const SHA = 'abc1234def5678abc1234def5678abc1234def56';
const FILE = '.github/workflows/staging-sentry.yml';
const DSN = '{"dsn":"https://key@o1.ingest.sentry.io/2"}';

/** @type {string} */
let dir;
const { FACTORY_GH_BIN, GH_STUB_DIR } = process.env;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'factory-sentry-'));
  process.env.FACTORY_GH_BIN = fileURLToPath(new URL('./gh-sentry-stub.mjs', import.meta.url));
  process.env.GH_STUB_DIR = dir;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
after(() => {
  removeClouds();
  for (const [name, value] of Object.entries({ FACTORY_GH_BIN, GH_STUB_DIR })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** @param {number} id @param {Record<string, any>} [extra] */
const run = (id, extra = {}) => ({
  databaseId: id,
  displayTitle: `staging-sentry ${SHA}`,
  status: 'completed',
  conclusion: 'success',
  url: `https://github.com/o/r/actions/runs/${id}`,
  ...extra,
});

/**
 * Runs the check on a product that is set up, but for `state` and `files` ("<ref>:<path>").
 * @param {Record<string, any>} [state]
 * @param {Record<string, string | null>} [files]
 * @param {number} [timeoutMs]
 */
function check(state = {}, files = {}, timeoutMs = 20_000) {
  /** @type {Record<string, string | null>} */
  const tree = {
    'origin/develop:sentry.config.json': DSN,
    [`origin/main:${FILE}`]: '',
    [`origin/develop:${FILE}`]: '',
    ...files,
  };
  const all = {
    variables: ['STAGING_URL', 'SENTRY_ORG', 'SENTRY_PROJECT'],
    secrets: ['SENTRY_READ_TOKEN'],
    runs: [],
    ...state,
  };
  writeFileSync(join(dir, 'state.json'), JSON.stringify(all));
  writeFileSync(join(dir, 'calls.log'), '');
  const git = (/** @type {string[]} */ args) => {
    if (args[0] === 'show') return tree[args[1]] ?? '';
    const path = args[args.length - 1] ?? '';
    return typeof tree[`${args[3]}:${path}`] === 'string' ? `${path}\n` : '';
  };
  const result = checkSentry({ repo: 'o/r', sha: SHA, git, timeoutMs, intervalMs: 10 });
  /** @type {string[][]} */
  const calls = readFileSync(join(dir, 'calls.log'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((text) => JSON.parse(text));
  return { ...result, calls, started: calls.filter((c) => c[0] === 'workflow') };
}

describe('checkMobileSentry', () => {
  it('never blocks, and always warns that no test error was sent', () => {
    for (const [config, says] of /** @type {const} */ ([
      [DSN, /^sentry: it has a DSN, but no test error was sent/],
      ['{"dsn":""}', /^sentry: there is no DSN.*no test error was sent.*sentry\.config\.json/],
      ['not json', /^sentry: there is no DSN/],
      [null, /^sentry: there is no DSN/],
    ])) {
      const git = (/** @type {string[]} */ args) =>
        args[0] === 'show' ? (config ?? '') : config === null ? '' : 'sentry.config.json\n';
      const { ok, warning } = checkMobileSentry({ git });
      assert.equal(ok, true);
      assert.match(warning, says);
    }
  });
});

describe('checkSentry', () => {
  it('blocks once with everything that is missing, and starts nothing', () => {
    const result = check(
      { variables: ['STAGING_URL'], secrets: [] },
      { 'origin/develop:sentry.config.json': '{"dsn":""}' },
    );
    assert.equal(result.ok, false);
    assert.match(result.detail, /4 thing\(s\) missing/);
    assert.match(result.fix, /DSN in sentry\.config\.json, in a PR into develop/);
    assert.match(result.fix, /gh variable set SENTRY_ORG --repo o\/r --body <organization slug>/);
    assert.match(result.fix, /gh variable set SENTRY_PROJECT --repo o\/r --body <project slug>/);
    assert.match(result.fix, /gh secret set SENTRY_READ_TOKEN --repo o\/r/);
    assert.deepEqual(
      result.calls.map((c) => c.slice(0, 2).join(' ')),
      ['variable list', 'secret list'],
    );
    assert.ok(result.calls.every((c) => c[c.indexOf('--json') + 1] === 'name'));
  });

  it('finds each missing setting by itself', () => {
    for (const [state, files, name] of /** @type {const} */ ([
      [{}, { 'origin/develop:sentry.config.json': null }, /the DSN/],
      [{}, { 'origin/develop:sentry.config.json': 'not json' }, /the DSN/],
      [{ variables: ['SENTRY_PROJECT'] }, {}, /SENTRY_ORG/],
      [{ variables: ['SENTRY_ORG'] }, {}, /SENTRY_PROJECT/],
      [{ secrets: ['SENTRY_AUTH_TOKEN'] }, {}, /SENTRY_READ_TOKEN/],
    ])) {
      const result = check(state, files);
      assert.equal(result.ok, false);
      assert.match(result.detail, /1 thing/);
      assert.match(result.fix, name);
    }
  });

  describe('in a cloud session', () => {
    const PROXY = 'Access to this GitHub Actions path is not permitted through this proxy.';
    const refused = { status: 403, body: { message: PROXY } };
    const VARIABLES = '/actions/variables';
    const SECRETS = '/actions/secrets';
    const names = (/** @type {string[]} */ ...list) => list.map((name) => ({ name }));
    const live = (/** @type {Record<string, any>} */ extra = {}) => ({
      [VARIABLES]: refused,
      [SECRETS]: refused,
      runs: [{ has: 'staging-sentry.yml', stdout: [run(7)] }],
      '/actions/runs/7/jobs': { jobs: [{ id: 7 }] },
      '/check-runs/7/annotations': [{ title: 'staging-sentry', message: 'It arrived.' }],
      ...extra,
    });
    /** @param {Record<string, any>} answers @param {Record<string, string | null>} [files] */
    const inCloud = (answers, files) => {
      const { env } = cloud(answers);
      const names = ['FACTORY_GH_BIN', 'FACTORY_GH_REST', 'FACTORY_GH_ANSWERS', 'FACTORY_GH_LOG'];
      const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
      for (const name of names) process.env[name] = env[name];
      try {
        return check({}, files, 0);
      } finally {
        for (const [name, value] of Object.entries(before)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    };

    it('lets the live run decide when the settings cannot be read', () => {
      const passed = inCloud(live());
      assert.deepEqual([passed.ok, passed.warning], [true, ''], passed.detail);
      const failed = inCloud(
        live({
          runs: [{ has: 'staging-sentry.yml', stdout: [run(7, { conclusion: 'failure' })] }],
          'POST /actions/workflows/staging-sentry.yml/dispatches': null,
        }),
      );
      assert.equal(failed.ok, false, failed.detail);
    });

    it('warns when nothing can tell: no settings and no live run', () => {
      const out = inCloud(live(), { [`origin/main:${FILE}`]: null });
      assert.equal(out.ok, true);
      assert.match(
        out.warning,
        /^sentry: a cloud session can't read whether Sentry is set up, and the live test was skipped/,
      );
    });

    it('still blocks for a missing DSN, and a missing setting it could read', () => {
      const dsn = inCloud(live(), { 'origin/develop:sentry.config.json': null });
      assert.match(dsn.fix, /the DSN/);
      const variable = inCloud(
        live({ [VARIABLES]: { total_count: 1, variables: names('SENTRY_ORG') } }),
      );
      assert.equal(variable.ok, false);
      assert.match(variable.fix, /SENTRY_PROJECT/);
      assert.doesNotMatch(variable.fix, /SENTRY_READ_TOKEN/);
      const down = { status: 502, body: { message: 'Bad Gateway' } };
      assert.throws(() => inCloud(live({ [SECRETS]: down })), GitHubUnavailableError);
    });
  });

  it('skips the live test with a warning when the workflow is not on main', () => {
    const result = check({}, { [`origin/main:${FILE}`]: null });
    assert.equal(result.ok, true);
    assert.match(result.warning, /^sentry: the live test was skipped/);
    assert.deepEqual(result.started, []);
  });

  it('blocks when develop has removed the workflow that main has', () => {
    const result = check({}, { [`origin/develop:${FILE}`]: null });
    assert.equal(result.ok, false);
    assert.match(result.fix, /^Restore it/);
    assert.deepEqual(result.started, []);
  });

  it('starts a run on develop, and waits for that one', () => {
    const other = run(9, { displayTitle: `staging-sentry ${'f'.repeat(40)}` });
    const result = check({ runs: [other], dispatched: run(10, { readsLeft: 2 }) });
    assert.equal(result.ok, true, result.detail);
    assert.equal(result.warning, '');
    assert.match(result.detail, /runs\/10/);
    assert.deepEqual(result.started, [
      'workflow run staging-sentry.yml --repo o/r --ref develop -f'.split(' ').concat(`sha=${SHA}`),
    ]);
  });

  it('uses a run for the same commit that passed or is still going', () => {
    const passed = check({ runs: [run(7)] });
    assert.equal(passed.ok, true);
    assert.deepEqual(passed.started, []);
    const going = check({ runs: [run(7, { conclusion: 'failure' }), run(8, { readsLeft: 2 })] });
    assert.equal(going.ok, true);
    assert.match(going.detail, /runs\/8/);
    assert.deepEqual(going.started, []);
  });

  it('replaces a run that had failed, and never mistakes it for the new one', () => {
    const old = run(7, { conclusion: 'failure' });
    const result = check({ runs: [old], dispatched: run(8) });
    assert.equal(result.ok, true);
    assert.equal(result.started.length, 1);
    // GitHub hasn't listed the new run yet: the old failure isn't its result.
    const lagging = check({ runs: [old] }, {}, 300);
    assert.equal(lagging.ok, false);
    assert.match(lagging.detail, /hasn't finished/);
  });

  it('blocks on the run it started when that fails, with its reason', () => {
    const failed = run(8, { conclusion: 'failure' });
    const result = check({
      dispatched: failed,
      notes: {
        8: [
          { title: null, message: 'Process completed with exit code 1.' },
          { title: 'staging-sentry', message: "The test error didn't arrive\nin Sentry." },
        ],
      },
    });
    assert.equal(result.ok, false);
    assert.equal(
      result.detail,
      "staging-sentry failed on abc1234: The test error didn't arrive in Sentry. (https://github.com/o/r/actions/runs/8)",
    );
    assert.match(result.fix, /run \/factory:verify again/);
    assert.equal(result.started.length, 1, 'it never retries by itself');
    const silent = check({ dispatched: run(8, { conclusion: 'cancelled' }), notes: { 8: [] } });
    assert.match(silent.detail, /ended as cancelled/);
  });

  it("warns when the run couldn't read Sentry", () => {
    const notes = { 7: [{ title: 'sentry-unreadable', message: "Sentry can't be read." }] };
    const result = check({ runs: [run(7)], notes });
    assert.equal(result.ok, true);
    assert.match(result.warning, /^sentry: Sentry can't be read\..*re-run .*runs\/7/);
  });

  it("warns when a passing run doesn't say that the error arrived", () => {
    const result = check({ runs: [run(7)], notes: { 7: [] } });
    assert.equal(result.ok, true);
    assert.match(result.warning, /doesn't say that the test error reached Sentry/);
  });

  it('takes out of an annotation what a shell or GitHub would act on', () => {
    const message = 'Bad `id` $(id) "x" \\ <b> @someone fixes #1';
    const failed = run(7, { conclusion: 'failure' });
    const notes = { 7: [{ title: 'staging-sentry', message }] };
    const { detail } = check({ dispatched: failed, notes });
    assert.match(detail, /: Bad id \(id\) x b someone fixes 1 \(https/);
  });

  it('blocks when the run is still going at the time limit', () => {
    assert.equal(TIMEOUT_MS, 15 * 60_000);
    const result = check({ runs: [run(7, { readsLeft: 9999 })] }, {}, 200);
    assert.equal(result.ok, false);
    assert.match(result.detail, /hasn't finished.*runs\/7/);
    assert.match(result.fix, /run \/factory:verify again/);
  });

  it('says GitHub is unavailable rather than guess', () => {
    for (const broken of ['variable list', 'secret list', 'run list', 'workflow run']) {
      assert.throws(() => check({ broken }), GitHubUnavailableError, broken);
    }
  });
});

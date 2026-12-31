// @ts-check
// T23–T24: the setup checklist format, its runner and the setup-check CLI.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
import { describe, it } from 'node:test';
import {
  allDone,
  allSteps,
  checkStep,
  defaultExec,
  formatResults,
  selectSteps,
} from '../../plugins/factory/scripts/lib/checklist.mjs';

/** @typedef {import('../../plugins/factory/scripts/lib/checklist.mjs').Step} Step */
/** @typedef {import('../../plugins/factory/scripts/lib/checklist.mjs').ExecResult} ExecResult */

const CLI = fileURLToPath(
  new URL('../../plugins/factory/scripts/setup-check.mjs', import.meta.url),
);

/**
 * A step with a verify command, answered by `reply`.
 * @param {Partial<Step['verify']>} verify
 */
const stepWith = (verify) =>
  /** @type {Step} */ ({
    id: 'x',
    module: 'bootstrap',
    scope: 'machine',
    who: 'you',
    do: 'Do x.',
    command: 'fix-x',
    verify: { run: ['tool', 'status'], ...verify },
  });
/** @param {ExecResult} result */
const replying = (result) => () => result;

describe('setup.json files', () => {
  const steps = allSteps();

  it('validate against the schema, with unique ids', () => {
    assert.ok(steps.length >= 10);
    assert.equal(new Set(steps.map((s) => s.id)).size, steps.length);
  });

  it("offer Operate's steps for a site and for an app, and Railway's only for a site", () => {
    const ids = (/** @type {string} */ platform) =>
      selectSteps(steps, {
        ...{ scope: 'product', platforms: [platform] },
        values: { repo: 'o/r', name: 'demo', owner: 'o', pluginRoot: '/plugin' },
      });
    const operate = steps
      .filter((s) => s.module === 'operate' && s.platforms?.includes('web'))
      .map((s) => s.id);
    assert.ok(operate.length >= 5);
    for (const platform of ['web', 'mobile'])
      assert.deepEqual(
        ids(platform)
          .filter((s) => s.module === 'operate')
          .map((s) => s.id),
        operate,
      );
    assert.doesNotMatch(JSON.stringify(ids('mobile')), /railway/i);
  });

  it("ask an extension's owner for the repo's protection and Operate, and for no account", () => {
    const pick = (/** @type {'machine' | 'product'} */ scope) =>
      selectSteps(steps, {
        ...{ scope, platforms: ['extension'] },
        values: { repo: 'o/r', name: 'demo', owner: 'o', pluginRoot: '/plugin' },
      });
    const product = pick('product');
    assert.deepEqual(
      product.map((s) => s.id).sort(),
      [
        ...[
          'develop-branch',
          'labels',
          'protect-repo',
          'production-environment',
          'secret-scanning',
        ],
        ...['operate-extension-files', 'operate-log-issue', 'operate-extension-cloud-environment'],
        ...['operate-daily-task', 'operate-extension-issue-task'],
      ].sort(),
    );
    for (const s of [...product, ...pick('machine')])
      assert.doesNotMatch(JSON.stringify(s), /sentry|railway|expo|testers|staging|apple/i, s.id);
    // Each in a browser too, for a cloud session.
    for (const s of product) if (s.who === 'you' && s.command) assert.ok(s.browser, s.id);
    const env = product.find((s) => s.id === 'operate-extension-cloud-environment');
    for (const text of [env?.do, env?.browser])
      assert.match(text ?? '', /package managers allowed, and no other domain, variable or secret/);
    const issue = product.find((s) => s.id === 'operate-extension-issue-task');
    for (const text of [issue?.do, issue?.browser])
      assert.match(text ?? '', /filtered to label bug and not factory:triaged or needs-triage/);
  });

  it('say for every mobile step how to do it in a browser, but for signing for iOS', () => {
    const mobile = steps.filter((s) => s.scope === 'product' && s.platforms?.includes('mobile'));
    const all = [...mobile, ...steps.filter((s) => s.scope === 'product' && !s.platforms)];
    const only = all.filter((s) => s.who === 'you' && s.command && !s.browser).map((s) => s.id);
    assert.deepEqual(only, ['ios-signing-keys']);
    assert.match(all.find((s) => s.id === only[0])?.do ?? '', /^Once, on any computer/);
    // The same version of Expo's CLI as releases use.
    const release = readFileSync(
      new URL(
        '../../plugins/factory/templates/mobile/.github/workflows/release.yml',
        import.meta.url,
      ),
      'utf8',
    );
    const cli = /eas-cli@[\d.]+/.exec(all.find((s) => s.id === only[0])?.command ?? '')?.[0];
    assert.ok(cli && release.includes(cli), cli);
    // The rest have it in `browser`, or are on a web page to begin with.
    for (const s of all)
      if (s.who === 'you' && s.id !== only[0])
        assert.match(s.browser ?? s.do, /https:\/\/|Scheduled page|same way|on the web/, s.id);
    assert.match(JSON.stringify(all.find((s) => s.id === 'apple-app')), /Request Access/);
    const text = JSON.stringify(mobile);
    for (const name of ['EXPO_TOKEN', 'expoProject', 'ascApp', 'SENTRY_AUTH_TOKEN'])
      assert.ok(text.includes(name), name);
    // Expo's token is for releases only: never a secret that a workflow on any branch can read.
    const token = mobile.find((s) => s.id === 'expo-token');
    assert.match(token?.command ?? '', /--env production /);
    assert.match(token?.browser ?? '', /environments, open production/);
  });

  it('have Claude apply the Railway config to staging, and the user apply it to production', () => {
    const byId = (/** @type {string} */ id) => steps.find((s) => s.id === id);
    const staging = byId('railway-config-staging');
    const production = byId('railway-config-production');
    assert.equal(staging?.who, 'claude');
    assert.equal(production?.who, 'you');
    for (const [step, env] of /** @type {const} */ ([
      [staging, 'staging'],
      [production, 'production'],
    ])) {
      assert.deepEqual(step?.verify?.run, [
        'railway',
        'config',
        'plan',
        '--environment',
        env,
        '--detailed-exit-code',
      ]);
    }
    // The guard lets Claude run the staging command and stops it running the production one.
    /** @type {{ expect: string, input: { command?: string } }[]} */
    const cases = JSON.parse(
      readFileSync(new URL('../guard/cases.json', import.meta.url), 'utf8'),
    ).cases;
    const expected = (/** @type {string | undefined} */ command) =>
      cases.find((c) => c.input.command === command)?.expect;
    assert.equal(expected(staging?.command), 'allow');
    assert.equal(expected(`${production?.command} --yes`), 'deny');
  });

  it('cover the machine checks in SPEC-bootstrap', () => {
    const machine = steps.filter((s) => s.scope === 'machine').map((s) => s.id);
    for (const id of [
      'node',
      'pnpm',
      'git',
      'gh-auth',
      'claude-auth',
      'plugins',
      'claude-github-app',
      'railway-auth',
    ]) {
      assert.ok(machine.includes(id), id);
    }
  });

  it('never read a secret value: verify commands only list names or statuses', () => {
    for (const step of steps) {
      const run = step.verify?.run.join(' ') ?? '';
      assert.doesNotMatch(run, /secret (set|get)|auth token|printenv|\.env\b/, step.id);
    }
  });
});

describe('selectSteps', () => {
  const steps = allSteps();

  it('picks one scope and the steps for the chosen platforms', () => {
    const webOnly = selectSteps(steps, { scope: 'machine', platforms: ['web'] }).map((s) => s.id);
    assert.ok(webOnly.includes('railway-auth'));
    const mobileOnly = selectSteps(steps, { scope: 'machine', platforms: ['mobile'] }).map(
      (s) => s.id,
    );
    assert.ok(!mobileOnly.includes('railway-auth'));
    assert.ok(mobileOnly.includes('node'));
  });

  it('fills product placeholders, and fails without them', () => {
    const product = selectSteps(steps, {
      scope: 'product',
      values: { repo: 'o/p', name: 'p', pluginRoot: '/plug' },
    });
    assert.match(
      product.find((s) => s.id === 'railway-staging')?.command ?? '',
      /^railway init --name p && /,
    );
    const protect = product.find((s) => s.id === 'protect-repo');
    assert.equal(protect?.command, 'node "/plug/scripts/protect-repo.mjs" o/p');
    assert.deepEqual(protect?.verify?.run, ['gh', 'api', 'repos/o/p/rulesets']);
    const files = product.find((s) => s.id === 'operate-files');
    assert.match(
      files?.verify?.pendingIf?.run.join(' ') ?? '',
      /repos\/o\/p\/contents\/.*ref=develop/,
    );
    assert.throws(() => selectSteps(steps, { scope: 'product' }), /no value for \{\{repo\}\}/);
  });
});

describe('checkStep', () => {
  it('passes when the command succeeds', () => {
    assert.equal(
      checkStep(stepWith({}), { exec: replying({ status: 0, stdout: '' }) }).state,
      'ok',
    );
  });

  it('fails when the command fails or the tool is missing', () => {
    assert.equal(
      checkStep(stepWith({}), { exec: replying({ status: 1, stdout: '' }) }).state,
      'missing',
    );
    const missing = checkStep(stepWith({}), {
      exec: replying({ status: null, stdout: '', missing: true }),
    });
    assert.deepEqual([missing.state, missing.note], ['missing', "tool isn't installed"]);
  });

  it('waits, rather than fails, when the check fails but its pendingIf check passes', () => {
    const step = stepWith({
      stdoutMatches: '^done',
      pendingIf: { run: ['tool', 'later'], stdoutMatches: '^queued', note: 'on its way' },
    });
    /** @param {Record<string, string>} out */
    const exec = (out) => {
      /** @type {string[][]} */
      const ran = [];
      return {
        ran,
        /** @param {string[]} argv */
        exec: (argv) => {
          ran.push(argv);
          return { status: 0, stdout: out[argv[1]] ?? '' };
        },
      };
    };
    const waiting = exec({ status: 'nope', later: 'queued' });
    const result = checkStep(step, { exec: waiting.exec });
    assert.deepEqual([result.state, result.note], ['pending', 'on its way']);
    assert.equal(checkStep(step, exec({ status: 'nope', later: 'nope' })).state, 'missing');
    const done = exec({ status: 'done' });
    assert.equal(checkStep(step, { exec: done.exec }).state, 'ok');
    assert.equal(done.ran.length, 1, 'pendingIf only runs when the check fails');
  });

  it('compares versions', () => {
    const step = stepWith({ minVersion: '22' });
    assert.equal(
      checkStep(step, { exec: replying({ status: 0, stdout: 'v22.20.8' }) }).state,
      'ok',
    );
    assert.equal(checkStep(step, { exec: replying({ status: 0, stdout: 'v26.1.0' }) }).state, 'ok');
    const old = checkStep(step, { exec: replying({ status: 0, stdout: 'v20.11.1' }) });
    assert.deepEqual([old.state, old.note], ['missing', '20.11.1; needs 22+']);
    const git = stepWith({ minVersion: '2.28' });
    assert.equal(
      checkStep(git, { exec: replying({ status: 0, stdout: 'git version 2.27.0' }) }).state,
      'missing',
    );
    assert.equal(
      checkStep(git, { exec: replying({ status: 0, stdout: 'git version 2.50.1.windows.1' }) })
        .state,
      'ok',
    );
  });

  it('asks for git 2.38, which release-version.mjs needs for merge-tree --write-tree', () => {
    const git = allSteps().find((s) => s.id === 'git');
    assert.ok(git);
    /** @param {string} version */
    const state = (version) =>
      checkStep(git, { exec: replying({ status: 0, stdout: `git version ${version}` }) }).state;
    assert.equal(state('2.37.7'), 'missing');
    assert.equal(state('2.38.0'), 'ok');
    assert.match(git.do, /git 2\.38 or later/);
  });

  it('matches output, without ever returning it', () => {
    const step = stepWith({ stdoutMatches: "(?=[\\s\\S]*'repo')(?=[\\s\\S]*'workflow')" });
    const both =
      "Logged in to github.com account someone\n  - Token scopes: 'gist', 'repo', 'workflow'";
    const ok = checkStep(step, { exec: replying({ status: 0, stdout: both }) });
    assert.equal(ok.state, 'ok');
    assert.ok(!formatResults([ok]).includes('someone'));
    assert.equal(
      checkStep(step, { exec: replying({ status: 0, stdout: "scopes: 'repo'" }) }).state,
      'missing',
    );
  });

  it('checks that a JSON list includes names', () => {
    const step = stepWith({
      includes: { field: 'name', values: ['factory-main', 'factory-develop'] },
    });
    const some = checkStep(step, {
      exec: replying({ status: 0, stdout: '[{"name":"factory-main"}]' }),
    });
    assert.deepEqual([some.state, some.note], ['missing', 'missing factory-develop']);
    const all = '[{"name":"factory-main"},{"name":"factory-develop"},{"name":"other"}]';
    assert.equal(checkStep(step, { exec: replying({ status: 0, stdout: all }) }).state, 'ok');
    assert.equal(
      checkStep(step, { exec: replying({ status: 0, stdout: 'not json' }) }).state,
      'missing',
    );
  });

  it('can count only list entries with given fields', () => {
    const step = stepWith({
      includes: { field: 'id', values: ['f@f', 'a@a'], where: { scope: 'user' } },
    });
    const list = (/** @type {object[]} */ data) =>
      replying({ status: 0, stdout: JSON.stringify(data) });
    const local = checkStep(step, {
      exec: list([
        { id: 'f@f', scope: 'local' },
        { id: 'a@a', scope: 'user' },
      ]),
    });
    assert.deepEqual([local.state, local.note], ['missing', 'missing f@f (scope user)']);
    const both = list([
      { id: 'f@f', scope: 'local' },
      { id: 'f@f', scope: 'user' },
      { id: 'a@a', scope: 'user' },
    ]);
    assert.equal(checkStep(step, { exec: both }).state, 'ok');
  });

  it('checks JSON fields and warns before a login expires', () => {
    const step = stepWith({
      json: { loggedIn: true },
      warnIfExpiresWithinDays: { field: 'loginExpiresAt', days: 7 },
    });
    const now = new Date('2026-12-16T00:00:00Z');
    const reply = (/** @type {object} */ data) =>
      replying({ status: 0, stdout: JSON.stringify(data) });
    assert.equal(checkStep(step, { exec: reply({ loggedIn: false }), now }).state, 'missing');
    assert.equal(
      checkStep(step, {
        exec: reply({ loggedIn: true, loginExpiresAt: '2027-01-12T00:00:00Z' }),
        now,
      }).state,
      'ok',
    );
    const soon = checkStep(step, {
      exec: reply({ loggedIn: true, loginExpiresAt: '2026-12-19T12:00:00Z' }),
      now,
    });
    assert.deepEqual([soon.state, soon.note], ['warn', 'expires in 3 days']);
  });

  it('asks for confirmation when a step has no verify, until it is confirmed', () => {
    const step = /** @type {Step} */ ({
      id: 'app',
      module: 'bootstrap',
      scope: 'machine',
      who: 'you',
      do: 'Install the app.',
    });
    const never = () => assert.fail('nothing to run');
    assert.equal(checkStep(step, { exec: never }).state, 'confirm');
    assert.equal(checkStep(step, { exec: never, confirmed: { app: '2026-12-16' } }).state, 'ok');
  });
});

describe('formatResults and allDone', () => {
  it('shows what to do for each step not done, and counts warnings and optional steps as done', () => {
    const missing = { step: stepWith({}), state: /** @type {const} */ ('missing') };
    const optional = {
      step: { ...stepWith({}), id: 'y', optional: true },
      state: /** @type {const} */ ('missing'),
    };
    const warn = {
      step: { ...stepWith({}), id: 'z' },
      state: /** @type {const} */ ('warn'),
      note: 'expires in 3 days',
    };
    const text = formatResults([missing, optional, warn]);
    assert.match(text, /^❌ x\n {3}Do x\.\n {3}run: fix-x/);
    assert.match(text, /❌ y \(optional\)/);
    assert.match(text, /⚠️ z — expires in 3 days/);
    assert.equal(allDone([missing, warn]), false);
    assert.equal(allDone([optional, warn]), true);
  });

  it('shows a waiting step with its note and nothing to do, and counts it as done', () => {
    const pending = {
      step: stepWith({}),
      state: /** @type {const} */ ('pending'),
      note: 'reaches main with the next release',
    };
    assert.equal(formatResults([pending]), '⏳ x — reaches main with the next release');
    assert.equal(allDone([pending]), true);
  });
});

describe('setup-check CLI', () => {
  /** @param {string[]} args @param {string} home @param {Record<string, string>} [env] */
  const cli = (args, home, env = {}) =>
    spawnSync(process.execPath, [CLI, ...args], {
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_CODE_REMOTE: '', FACTORY_HOME: home, ...env },
    });

  it('in a cloud session says it needs a computer, runs nothing and records nothing', () => {
    const home = mkdtempSync(join(tmpdir(), 'factory-home-'));
    const ran = join(home, 'ran');
    // Every tool a step could start is this one, which leaves a trace.
    const tools = join(home, 'tools');
    mkdirSync(tools);
    for (const tool of ['git', 'gh', 'node', 'pnpm', 'claude', 'railway', 'sh', 'bash']) {
      writeFileSync(join(tools, tool), `#!/bin/sh\necho ${tool} >> "${ran}"\n`);
      chmodSync(join(tools, tool), 0o755);
    }
    const env = { CLAUDE_CODE_REMOTE: 'true', FACTORY_GH_BIN: '', PATH: tools };
    try {
      for (const args of [
        [],
        ['--platforms', 'web'],
        ['--confirm', 'claude-github-app'],
        ['--confirm', 'railway-github-staging', '--product', 'o/a'],
      ]) {
        const out = cli(args, home, env);
        assert.equal(out.status, 1, out.stderr);
        assert.match(out.stdout, /^This checklist needs your own computer/);
        const json = JSON.parse(cli([...args, '--json'], home, env).stdout);
        assert.deepEqual([json.done, json.cloud, json.steps], [false, true, []]);
      }
      assert.ok(!existsSync(join(home, 'setup.json')));
      assert.ok(!existsSync(ran));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('in a cloud session lists a product’s steps and how to do each, checks none and exits 1', () => {
    const home = mkdtempSync(join(tmpdir(), 'factory-home-'));
    const ran = join(home, 'ran');
    const tools = join(home, 'tools');
    mkdirSync(tools);
    for (const tool of ['git', 'gh', 'node', 'railway', 'sh']) {
      writeFileSync(join(tools, tool), `#!/bin/sh\necho ${tool} >> "${ran}"\n`);
      chmodSync(join(tools, tool), 0o755);
    }
    const env = { CLAUDE_CODE_REMOTE: 'true', FACTORY_GH_BIN: '', PATH: tools };
    try {
      const mobile = ['--product', 'o/a', '--platforms', 'mobile'];
      const out = cli(mobile, home, env);
      assert.equal(out.status, 1, out.stderr);
      assert.match(out.stdout, /None of these steps was checked, and nothing was changed/);
      assert.match(out.stdout, /^ {3}Import the two rulesets/m);
      for (const page of ['rules', 'environments', 'security_analysis'])
        assert.ok(out.stdout.includes(`https://github.com/o/a/settings/${page}`), page);
      // Only signing for iOS needs a computer, and it says so with the command.
      assert.equal(out.stdout.split('on a computer, in a terminal: ').length, 2);
      assert.match(out.stdout, /in a terminal: git clone .* credentials --platform ios$/m);
      assert.doesNotMatch(
        out.stdout,
        /[✅❌❓]|railway|\.mjs|in your own terminal|confirm it once|\{\{/,
      );

      const json = JSON.parse(cli([...mobile, '--json'], home, env).stdout);
      assert.deepEqual([json.done, json.cloud], [false, true]);
      assert.ok(json.steps.length > 10);
      assert.ok(json.steps.every((/** @type {any} */ s) => s.state === 'unchecked' && s.how));
      assert.equal(json.steps.filter((/** @type {any} */ s) => s.command).length, 1);

      const android = cli([...mobile, '--stores', 'android'], home, env).stdout;
      assert.match(android, /google-play-key/);
      assert.doesNotMatch(android, /apple-app|ios-signing-keys/);
      assert.equal(cli(['--product', 'not a repo'], home, env).status, 2);
      assert.equal(cli([...mobile, '--stores', 'IOS'], home, env).status, 2);
      assert.ok(!existsSync(ran));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('records a confirmation, and refuses steps that are verified instead', () => {
    const home = mkdtempSync(join(tmpdir(), 'factory-home-'));
    try {
      const ok = cli(['--confirm', 'claude-github-app'], home);
      assert.equal(ok.status, 0, ok.stderr);
      const state = JSON.parse(readFileSync(join(home, 'setup.json'), 'utf8'));
      assert.ok(Date.parse(state.confirmed['claude-github-app']) > 0);
      assert.equal(cli(['--confirm', 'node'], home).status, 2);
      assert.equal(cli(['--confirm', 'nope'], home).status, 2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('records a product step’s confirmation for that product only', () => {
    const home = mkdtempSync(join(tmpdir(), 'factory-home-'));
    try {
      const without = cli(['--confirm', 'railway-github-staging'], home);
      assert.equal(without.status, 2);
      assert.match(without.stderr, /add --product/);
      assert.equal(cli(['--confirm', 'claude-github-app', '--product', 'o/a'], home).status, 2);

      const ok = cli(['--confirm', 'railway-github-staging', '--product', 'o/a'], home);
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /railway-github-staging confirmed for o\/a/);
      const state = JSON.parse(readFileSync(join(home, 'setup.json'), 'utf8'));
      assert.deepEqual(Object.keys(state.confirmed), ['railway-github-staging@o/a']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('prints the product in a product step’s confirm command', () => {
    const step = { ...stepWith({}), id: 'p', scope: /** @type {const} */ ('product') };
    delete step.verify;
    const text = formatResults([{ step, state: /** @type {const} */ ('confirm') }], {
      product: 'o/a',
    });
    assert.match(text, /then confirm: node setup-check\.mjs --confirm p --product o\/a/);
  });

  it('prints a confirm command that runs as shown, given the plugin folder (T36)', () => {
    const step = { ...stepWith({}), id: 'm', scope: /** @type {const} */ ('machine') };
    delete step.verify;
    const text = formatResults([{ step, state: /** @type {const} */ ('confirm') }], {
      pluginRoot: 'C:/Users/u/.claude/plugins/cache/factory/factory/1.0.0',
    });
    assert.match(
      text,
      /then confirm: node "C:\/Users\/u\/\.claude\/plugins\/cache\/factory\/factory\/1\.0\.0\/scripts\/setup-check\.mjs" --confirm m$/m,
    );
  });

  it('rejects a malformed product', () => {
    const r = cli(['--product', 'not a repo'], tmpdir());
    assert.equal(r.status, 2);
    assert.match(r.stderr, /owner\/name/);
  });
});

describe('defaultExec', () => {
  it('sets _ to the command it runs, as a shell does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-exec-'));
    try {
      const windows = process.platform === 'win32';
      const probe = join(dir, windows ? 'probe.cmd' : 'probe');
      if (windows) writeFileSync(probe, '@echo %_%\r\n');
      else {
        writeFileSync(probe, '#!/usr/bin/env node\nconsole.log(process.env._);\n');
        chmodSync(probe, 0o755);
      }
      const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
      const env = {
        ...process.env,
        [pathKey]: `${dir}${delimiter}${process.env[pathKey] ?? ''}`,
        // What the shell that started setup-check leaves behind.
        _: process.execPath,
      };
      const r = defaultExec(env)(['probe']);
      assert.equal(r.status, 0);
      assert.equal(r.stdout.trim(), probe);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

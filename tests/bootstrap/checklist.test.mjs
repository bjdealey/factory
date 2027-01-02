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
  formatForBrowser,
  formatNext,
  formatResults,
  nextStep,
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
    // The rest have it in `browser`, or are on a web page to begin with: a release step's is its link.
    for (const s of all)
      if (s.who === 'you' && s.id !== only[0]) {
        if (s.for === 'release') assert.match(s.link ?? '', /^https:\/\//, s.id);
        if (s.for !== 'release' || s.command)
          assert.match(s.browser ?? s.do, /https:\/\/|Scheduled page|same way|on the web/, s.id);
      }
    assert.match(JSON.stringify(all.find((s) => s.id === 'apple-api-access')), /Request Access/);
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

  it('mark every step that a website needs for its release, in an order that works from the top', () => {
    const web = selectSteps(steps, {
      ...{ scope: 'product', platforms: ['web'] },
      values: { repo: 'o/demo', name: 'demo', pluginRoot: '/plugin' },
    });
    const mine = web.filter((s) => s.module === 'ship-web');
    for (const s of mine) assert.equal(s.for, s.optional ? undefined : 'release', s.id);
    for (const s of web.filter((x) => x.module === 'operate')) assert.equal(s.for, 'operate', s.id);

    const order = web.map((s) => s.id);
    for (const [k, s] of web.entries())
      for (const need of s.needs ?? [])
        assert.ok(order.indexOf(need) < k, `${s.id} comes after ${need}`);
    // With no account at all: the sign-in first, then what it makes possible.
    /** @type {Record<string, string[]>} */
    const needs = {
      'railway-github-app': ['railway-account'],
      'railway-staging': ['railway-account'],
      'railway-config-staging': ['railway-staging', 'railway-github-app'],
      'staging-healthy': ['railway-config-staging'],
      'railway-config-production': ['railway-staging'],
      'production-url': ['railway-staging'],
      'railway-token': ['railway-staging', 'production-environment'],
      'sentry-project': ['sentry-organization'],
      'sentry-dsn': ['sentry-project'],
      'sentry-release-token': ['sentry-organization', 'production-environment'],
      'sentry-read-token': ['sentry-project'],
    };
    for (const s of mine.filter((x) => !x.optional)) assert.deepEqual(s.needs, needs[s.id], s.id);
    assert.equal(mine[0].id, 'railway-account');
  });

  it("link a website's steps to the page itself, and never to a service's home page", () => {
    const pick = (/** @type {Record<string, string>} */ more) =>
      selectSteps(steps, {
        ...{ scope: 'product', platforms: ['web'] },
        values: { repo: 'o/demo', name: 'demo', pluginRoot: '/plugin', ...more },
      }).filter((s) => s.module === 'ship-web' && s.who === 'you');
    const project = 'https://railway.com/project/1a2b';
    for (const s of pick({ railwayProject: project })) {
      assert.ok(s.see, s.id);
      // This one is a command in the product folder, with no page.
      if (s.id === 'railway-config-production') assert.ok(s.command && !s.link);
      else assert.ok(new URL(s.link ?? '').pathname.length > 1, s.id);
      assert.notEqual(s.link, 'https://railway.com/dashboard', s.id);
      // All but that one can be done with only a browser.
      if (s.command && s.id !== 'railway-config-production') assert.ok(s.browser, s.id);
    }
    const inProject = ['production-url', 'railway-token'];
    // Where Railway's address for the project isn't known, the step names the project to open.
    for (const s of pick({}).filter((x) => inProject.includes(x.id))) {
      assert.equal(s.link, 'https://railway.com/dashboard', s.id);
      for (const text of [s.do, s.browser ?? s.do]) assert.match(text, /project demo/, s.id);
    }
    for (const s of pick({ railwayProject: project }).filter((x) => inProject.includes(x.id)))
      assert.equal(s.link, project, s.id);
  });

  it('have Claude connect staging to the repo, and never production', () => {
    const step = steps.find((s) => s.id === 'railway-config-staging');
    assert.equal(step?.who, 'claude');
    assert.match(step?.command ?? '', /--environment staging/);
    // `service source connect` connects a service, with no word on which environments follow.
    assert.doesNotMatch(JSON.stringify(steps.map((s) => s.command)), /source connect/);
    // The owner's way, where Claude can't: Railway holds the change back until Deploy is pressed.
    assert.match(
      step?.browser ?? '',
      /environment staging.*"Connect Repo".*develop.*choose Deploy/,
    );
    assert.match(step?.do ?? '', /If it fails, .*"Connect Repo".*choose Deploy/);
  });

  it('check, for each step that reads the linked Railway project, that it is this product’s', () => {
    for (const step of steps) {
      for (const check of [step.verify, step.verify?.pendingIf])
        if (check?.run[0] === 'railway' && check.run[1] !== 'whoami')
          assert.equal(check.linkedProject, '{{name}}', step.id);
      if (/railway (add|config apply)/.test(step.command ?? ''))
        assert.match(step.do, /railway status.*project {{name}}/, step.id);
    }
  });

  it("give a website's owner commands that PowerShell 5.1 and a Unix shell both run", () => {
    const mine = steps.filter(
      (s) => s.who === 'you' && s.command && (!s.platforms || s.platforms.includes('web')),
    );
    assert.ok(mine.length >= 10);
    for (const { id, command = '', do: how } of mine) {
      const bare = command.replace(/"[^"]*"/g, '""');
      // No && or ||; outside quotes no list (a,b), variable (@a) or redirection (<a>).
      assert.doesNotMatch(bare, /&&|\|\||,|(^|\s)@|[<>]/, id);
      if (/(^|; )(npm|pnpm|railway) /.test(command)) assert.match(how, /\.cmd/, id);
    }
  });

  it("name Sentry's permissions as its form does", () => {
    const step = steps.find((s) => s.id === 'sentry-read-token');
    for (const text of [step?.do, step?.browser])
      assert.match(text ?? '', /"Issue & Event" and "Project" on Read/);
  });

  it('pass over staging while it is still being built', () => {
    const step = selectSteps(steps, {
      ...{ scope: 'product', platforms: ['web'] },
      values: { repo: 'o/demo', name: 'demo', pluginRoot: '/plugin' },
    }).find((s) => s.id === 'staging-healthy');
    assert.ok(step);
    const state = (/** @type {string} */ status, project = 'demo') =>
      checkStep(step, {
        exec: (argv) => {
          if (argv[0] === 'node') return { status: 1, stdout: '' };
          if (argv[1] === 'status') return { status: 0, stdout: JSON.stringify({ name: project }) };
          assert.ok(argv.join(' ').includes('--service app --environment staging'));
          return { status: 0, stdout: JSON.stringify({ status }) };
        },
      }).state;
    for (const building of ['QUEUED', 'WAITING', 'INITIALIZING', 'BUILDING', 'DEPLOYING'])
      assert.equal(state(building), 'pending', building);
    for (const over of ['FAILED', 'CRASHED', 'SUCCESS', 'NEEDS_APPROVAL'])
      assert.equal(state(over), 'missing', over);
    assert.equal(state('BUILDING', 'other'), 'missing');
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

describe('the fields of a step', () => {
  /** @param {object[]} list */
  const load = (list) => {
    const root = mkdtempSync(join(tmpdir(), 'factory-steps-'));
    try {
      // In two files, as they are in the plugin.
      for (const [k, steps] of [list.slice(0, 1), list.slice(1)].entries()) {
        mkdirSync(join(root, 'skills', `m${k}`), { recursive: true });
        writeFileSync(join(root, 'skills', `m${k}`, 'setup.json'), JSON.stringify(steps));
      }
      return allSteps(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const step = (/** @type {string} */ id, /** @type {object} */ more = {}) => ({
    ...{ id, module: 'm', scope: 'product', who: 'claude', do: 'Do it.' },
    ...more,
  });

  it('may be for, waitsFor, needs, gives and see, and may all be left out', () => {
    const full = step('b', {
      ...{ who: 'you', for: 'release', waitsFor: 'Apple', needs: ['a'] },
      ...{ gives: 'mobile.ascApp', see: 'It says so.', link: 'https://x.test/page' },
    });
    assert.deepEqual(load([step('a'), full]), [step('a'), full]);
    for (const wrong of [
      { for: 'later' },
      { waitsFor: '' },
      { waitsFor: true },
      { needs: 'a' },
      { needs: [] },
      { needs: ['a', 'a'] },
      { gives: 'not a field' },
      { see: '' },
    ])
      assert.throws(
        () => load([step('a'), step('b', wrong)]),
        /setup\.json: /,
        JSON.stringify(wrong),
      );
  });

  it("must say what to see and where, for a release step of the owner's", () => {
    const mine = { who: 'you', for: 'release' };
    const see = 'It says so.';
    const link = 'https://x.test/page';
    assert.throws(() => load([step('a', { ...mine, link })]), /"see"/);
    assert.throws(() => load([step('a', { ...mine, see })]), /"command"/);
    for (const ok of [{ link }, { command: 'x' }, { link, command: 'x' }])
      assert.equal(load([step('a', { ...mine, see, ...ok })]).length, 1);
    // Claude's own, and the owner's that isn't for the release, may leave them out.
    load([step('a', { for: 'release' }), step('b', { who: 'you', for: 'operate' })]);
  });

  it('refuse a need that no step of the same list meets', () => {
    const web = { platforms: ['web'] };
    /** @type {[object, object, RegExp][]} */
    const wrong = [
      [{}, { needs: ['c'] }, /"b" needs "c", which no step has/],
      [{ scope: 'machine' }, { needs: ['a'] }, /"b" needs "a", which isn't always in its list/],
      [web, { needs: ['a'] }, /isn't always in its list/],
      [web, { platforms: ['web', 'mobile'], needs: ['a'] }, /isn't always in its list/],
      [{ stores: ['ios'] }, { needs: ['a'] }, /isn't always in its list/],
      [{ optional: true }, { needs: ['a'] }, /"b" needs "a", which is optional/],
    ];
    for (const [a, b, message] of wrong)
      assert.throws(() => load([step('a', a), step('b', b)]), message, JSON.stringify([a, b]));
    load([step('a', { platforms: ['web', 'mobile'] }), step('b', { ...web, needs: ['a'] })]);
    load([step('a', { optional: true }), step('b', { optional: true, needs: ['a'] })]);
  });

  it('refuse steps that need each other, and an id that is used twice', () => {
    assert.throws(() => load([step('a', { needs: ['a'] })]), /need each other: a → a/);
    const ring = [step('a', { needs: ['c'] }), step('b', { needs: ['a'] })];
    assert.throws(
      () => load([...ring, step('c', { needs: ['b'] })]),
      /need each other: a → c → b → a/,
    );
    assert.throws(() => load([step('a'), step('a')]), /"a" is used twice/);
  });
});

describe('nextStep', () => {
  /** @typedef {import('../../plugins/factory/scripts/lib/checklist.mjs').Result} Result */
  /** @param {string} id @param {Result['state']} state @param {Partial<Step>} [more] */
  const at = (id, state, more = {}) =>
    /** @type {Result} */ ({ step: { ...stepWith({}), id, ...more }, state });
  /** @param {Result[]} results */
  const pick = (results) => nextStep(results).next?.step.id ?? null;

  it('is the first step in the order that is not done and whose needs are', () => {
    const b = { needs: ['c'] };
    assert.equal(pick([at('a', 'ok'), at('b', 'missing', b), at('c', 'confirm')]), 'c');
    assert.equal(pick([at('a', 'ok'), at('b', 'missing', b), at('c', 'ok')]), 'b');
    assert.equal(pick([at('a', 'ok'), at('b', 'missing', b), at('c', 'warn')]), 'b');
    assert.equal(pick([at('a', 'missing'), at('b', 'missing')]), 'a');
  });

  it('is null when nothing is left, and an optional step is not left', () => {
    const none = nextStep([at('a', 'ok'), at('b', 'warn'), at('c', 'missing', { optional: true })]);
    assert.deepEqual(none, { next: null, note: null });
  });

  it('passes over a step that finishes by itself, and what needs it waits', () => {
    const waits = at('b', 'missing', { needs: ['a'] });
    const last = at('d', 'missing', { needs: ['b'] });
    assert.equal(pick([at('a', 'pending'), waits, at('c', 'missing'), last]), 'c');

    const { next, note } = nextStep([at('a', 'pending'), at('x', 'pending'), waits, last]);
    assert.equal(next, null);
    assert.match(note ?? '', /nothing to do right now, but it isn't all done/);
    assert.match(note ?? '', /b, d can only be done once a has finished by itself/);
    assert.doesNotMatch(note ?? '', /\bx\b/);

    const only = nextStep([at('a', 'pending')]);
    assert.equal(only.next, null);
    assert.match(only.note ?? '', /a finishes by itself/);
  });

  it('is shown on its own, with what to do, where, and what to see then', () => {
    const step = { ...stepWith({}), link: 'https://x.test/page', see: 'A tick.' };
    assert.equal(
      formatNext({ step, state: 'missing' }),
      'Next step: x\n   Do x.\n   run: fix-x\n   see: https://x.test/page\n   when it’s done: A tick.'.replace(
        '’',
        "'",
      ),
    );
    const claude = /** @type {Step} */ ({ ...step, who: 'claude' });
    assert.match(
      formatNext({ step: claude, state: 'missing' }),
      /^Next step, for Claude: x\n {3}Do x\./,
    );
    assert.match(
      formatNext({ step, state: 'missing', note: 'too old' }),
      /^Next step: x — too old\n/,
    );
    // In a browser it's the owner's, when the step says how.
    assert.match(
      formatNext(
        { step: { ...claude, browser: 'Press it.' }, state: 'missing' },
        { browser: true },
      ),
      /^Next step: x\n {3}Press it\.\n {3}see/,
    );
  });

  it('says how to confirm a step that can only be confirmed', () => {
    const step = { ...stepWith({}), scope: /** @type {const} */ ('product') };
    const options = { product: 'o/a', pluginRoot: '/plug' };
    const line = '   then confirm: node "/plug/scripts/setup-check.mjs" --confirm x --product o/a';
    assert.ok(formatNext({ step, state: 'confirm' }, options).endsWith(line));
    assert.ok(!formatNext({ step, state: 'missing' }, options).includes('confirm'));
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

  it('fails, with the reason, when the folder is linked with another Railway project', () => {
    const step = stepWith({ linkedProject: 'demo' });
    const check = (/** @type {ExecResult} */ status) => {
      /** @type {string[][]} */
      const ran = [];
      const result = checkStep(step, {
        exec: (argv) => {
          ran.push(argv);
          return argv[0] === 'railway' ? status : { status: 0, stdout: '' };
        },
      });
      return { ...result, ran: ran.length };
    };
    const linked = (/** @type {string} */ name) => ({
      status: 0,
      stdout: JSON.stringify({ name }),
    });
    assert.equal(check(linked('demo')).state, 'ok');
    const other = check(linked('secret-client'));
    assert.deepEqual([other.state, other.ran], ['missing', 1]);
    assert.match(other.note ?? '', /linked with another Railway project, not demo: .*railway link/);
    assert.doesNotMatch(other.note ?? '', /secret-client/);
    for (const none of [
      { status: 1, stdout: '' },
      { status: 0, stdout: 'not json' },
      { status: 0, stdout: 'null' },
    ])
      assert.match(check(none).note ?? '', /isn't linked with the Railway project demo/);
    const gone = check({ status: null, stdout: '', missing: true });
    assert.equal(gone.note, "railway isn't installed");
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

  it('lists a step without the newer fields as before', () => {
    const step = { ...stepWith({}), link: 'https://x.test/page' };
    const how = '   Do x.\n   run: fix-x\n   see: https://x.test/page';
    assert.equal(formatResults([{ step, state: 'missing' }]), `❌ x\n${how}`);
    assert.equal(
      formatForBrowser([step]),
      `▫️ x\n${how.replace('run:', 'on a computer, in a terminal:')}`,
    );
    assert.equal(nextStep([{ step, state: 'missing' }]).next?.step, step);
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
        ['--confirm', 'railway-github-app', '--product', 'o/a'],
      ]) {
        const out = cli(args, home, env);
        assert.equal(out.status, 1, out.stderr);
        assert.match(out.stdout, /^This checklist needs your own computer/);
        const json = JSON.parse(cli([...args, '--json'], home, env).stdout);
        assert.deepEqual([json.done, json.cloud, json.steps], [false, true, []]);
        assert.deepEqual([json.next, json.nextNote], [null, json.detail]);
      }
      assert.ok(!existsSync(join(home, 'setup.json')));
      assert.ok(!existsSync(ran));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  const OPEN = 'https://railway.com/project/1a2b?environmentId=3c';
  /**
   * A machine on which each tool answers as `script` says, by its arguments.
   * @param {string} home @param {Record<string, Record<string, string>>} tools the
   *   answer to each first argument, or '' to fail
   */
  const machineWith = (home, tools) => {
    const dir = join(home, 'tools');
    mkdirSync(dir);
    const windows = process.platform === 'win32';
    for (const [tool, says] of Object.entries(tools)) {
      const lines = Object.entries(says).map(([arg, answer]) =>
        windows
          ? `if "%1"=="${arg}" (${answer ? `echo ${answer}` : 'exit /b 1'}) & if "%1"=="${arg}" exit /b 0`
          : `[ "$1" = ${arg} ] && { ${answer ? `echo '${answer}'; exit 0` : 'exit 1'}; }`,
      );
      lines.unshift(windows ? '@echo off' : '#!/bin/sh');
      lines.push(windows ? 'exit /b 1' : 'exit 1');
      const file = join(dir, windows ? `${tool}.cmd` : tool);
      writeFileSync(file, lines.join(windows ? '\r\n' : '\n') + '\n');
      chmodSync(file, 0o755);
    }
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    // gh is a program that isn't there, so every check through it fails.
    return { FACTORY_GH_BIN: join(home, 'no-gh'), [pathKey]: dir };
  };

  /** A gh that is signed in with both scopes. @param {string} home */
  const signedInGh = (home) => {
    const file = join(home, 'gh.mjs');
    writeFileSync(file, "console.log(\"Token scopes: 'repo', 'workflow'\");\n");
    return { FACTORY_GH_BIN: file };
  };

  it('gives the next step in the JSON, and last in the printed list, with its own page', () => {
    const home = mkdtempSync(join(tmpdir(), 'factory-home-'));
    try {
      const env = machineWith(home, {
        railway: { status: '{"name":"demo"}', open: OPEN },
      });
      const web = ['--product', 'o/demo', '--platforms', 'web'];
      const json = JSON.parse(cli([...web, '--json'], home, env).stdout);
      assert.equal(json.done, false);
      assert.equal(json.next.id, 'develop-branch');
      assert.deepEqual(json.next, {
        ...{ id: 'develop-branch', who: 'claude', state: 'missing', note: null },
        ...{ do: 'new-repo creates the develop branch.', command: null, link: null },
        ...{ see: null, confirm: null },
      });
      assert.equal(json.nextNote, null);
      const out = cli(web, home, env).stdout;
      assert.match(
        out,
        /Result: not done yet\. .*\n\nNext step, for Claude: develop-branch\n {3}.*\n$/,
      );
      // The project that the folder is linked with, without the environment that Railway adds.
      assert.match(out, /❌ railway-token[^❌]* see: https:\/\/railway\.com\/project\/1a2b\n/);
      assert.match(out, /❌ railway-token[^❌]* when it's done: /);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('ends with how to confirm the next step, in the JSON too, until it is confirmed', () => {
    const home = mkdtempSync(join(tmpdir(), 'factory-home-'));
    try {
      // Every other machine step is checked, and none of their tools is there but these.
      const env = machineWith(home, {
        node: { '--version': 'v22.0.0' },
        pnpm: { '--version': '9.0.0' },
        git: { '--version': 'git version 2.50.0', var: 'x' },
        claude: {
          auth: '{"loggedIn":true}',
          plugin:
            '[{"id":"factory@factory","scope":"user"},{"id":"agent-skills@addy-agent-skills","scope":"user"}]',
        },
      });
      const gh = signedInGh(home);
      const run = (/** @type {string[]} */ args) => cli(args, home, { ...env, ...gh });
      const args = ['--platforms', 'extension'];
      const { next } = JSON.parse(run([...args, '--json']).stdout);
      assert.deepEqual([next.id, next.state], ['claude-github-app', 'confirm']);
      assert.match(next.confirm, /^node ".*setup-check\.mjs" --confirm claude-github-app$/);
      const out = run(args).stdout;
      assert.match(out, /Do the step below and confirm it, then run this again\./);
      assert.ok(out.endsWith(`   then confirm: ${next.confirm}\n`), out);
      run(['--confirm', 'claude-github-app']);
      assert.equal(JSON.parse(run([...args, '--json']).stdout).next, null);
      assert.match(run(args).stdout, /Result: all done\.\n$/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('links to the list of projects when Railway gives no address of one', () => {
    const name = (/** @type {string} */ n) => JSON.stringify({ name: n });
    for (const says of [
      { status: '', open: '' },
      { status: name('demo'), open: '' },
      { status: name('demo'), open: 'https://railway.com.example.test/project/1a2b' },
      // Linked with another product's project.
      { status: name('other'), open: OPEN },
    ]) {
      const home = mkdtempSync(join(tmpdir(), 'factory-home-'));
      try {
        const env = machineWith(home, { railway: says });
        const out = cli(['--product', 'o/demo', '--platforms', 'web'], home, env).stdout;
        assert.match(out, /railway-token[^❌]* see: https:\/\/railway\.com\/dashboard\n/);
        assert.doesNotMatch(out, /example\.test/);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  });

  it('gives a next step in a cloud session too, and says that nothing was checked', () => {
    const env = { CLAUDE_CODE_REMOTE: 'true', FACTORY_GH_BIN: '' };
    for (const platform of ['web', 'mobile', 'extension']) {
      const args = ['--product', 'o/demo', '--platforms', platform];
      const json = JSON.parse(cli([...args, '--json'], tmpdir(), env).stdout);
      assert.equal(json.next.id, json.steps[0].id);
      assert.equal(json.next.do, json.steps[0].how);
      assert.match(json.nextNote, /Nothing was checked, so this is always the first step/);
      const out = cli(args, tmpdir(), env).stdout;
      assert.match(
        out,
        /\n\nNothing was checked, so .*\nNext step, for Claude: develop-branch\n {3}.*\n$/,
      );
    }
    const web = cli(['--product', 'o/demo', '--platforms', 'web', '--json'], tmpdir(), env);
    const token = JSON.parse(web.stdout).steps.find(
      (/** @type {any} */ s) => s.id === 'railway-token',
    );
    assert.match(token.see, /RAILWAY_TOKEN/);
    // Only what runs in the product folder is left for a computer.
    assert.deepEqual(
      JSON.parse(web.stdout)
        .steps.filter((/** @type {any} */ s) => s.command && s.who === 'you')
        .map((/** @type {any} */ s) => s.id),
      ['railway-config-production'],
    );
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
      assert.match(
        out.stdout,
        /in a terminal: node -e .*git clone .* credentials --platform ios'.*$/m,
      );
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
      const without = cli(['--confirm', 'railway-github-app'], home);
      assert.equal(without.status, 2);
      assert.match(without.stderr, /add --product/);
      assert.equal(cli(['--confirm', 'claude-github-app', '--product', 'o/a'], home).status, 2);

      const ok = cli(['--confirm', 'railway-github-app', '--product', 'o/a'], home);
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /railway-github-app confirmed for o\/a/);
      const state = JSON.parse(readFileSync(join(home, 'setup.json'), 'utf8'));
      assert.deepEqual(Object.keys(state.confirmed), ['railway-github-app@o/a']);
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

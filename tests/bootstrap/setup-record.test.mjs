// @ts-check
// Cycle 5, R3: spec/cycles/<slug>/setup.json, which says how far each step is that a release needs.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { allSteps, selectSteps } from '../../plugins/factory/scripts/lib/checklist.mjs';
import { specBranch } from '../../plugins/factory/scripts/lib/cycle.mjs';
import {
  RefusedError,
  SetupRecordError,
  checkRecord,
  makeRecord,
  parseRecord,
  readRecord,
  releaseSteps,
  setupPath,
} from '../../plugins/factory/scripts/lib/setup-record.mjs';

/** @typedef {import('../../plugins/factory/scripts/lib/checklist.mjs').Step} Step */
/** @typedef {import('../../plugins/factory/scripts/lib/checklist.mjs').Result} Result */

const CLI = fileURLToPath(
  new URL('../../plugins/factory/scripts/setup-check.mjs', import.meta.url),
);
const PATH = 'spec/cycles/v1/setup.json';

/** @param {string} id @param {Partial<Step>} [more] @returns {Step} */
const step = (id, more = {}) => ({
  ...{ id, module: 'm', scope: 'product', for: 'release', who: 'you', do: `Do ${id}.` },
  ...more,
});
const verify = { run: ['tool'] };
const pendingIf = { run: ['tool', 'later'], note: 'soon' };

/** Answers each check with a state. @param {Record<string, Result['state']>} states */
const answers = (states) => (/** @type {Step} */ s) =>
  /** @type {Result} */ ({ step: s, state: states[s.id] ?? 'missing' });

/** @param {() => unknown} run @param {string} problem @param {string[]} [steps] */
const fails = (run, problem, steps) =>
  assert.throws(run, (err) => {
    assert.ok(err instanceof SetupRecordError, String(err));
    assert.equal(err.problem, problem);
    if (steps) assert.deepEqual(err.steps, steps);
    return true;
  });

describe('reading the record', () => {
  const steps = [
    step('a', { verify }),
    step('apple', { waitsFor: 'Apple' }),
    step('app', { needs: ['apple'] }),
    step('later', { for: 'operate' }),
    step('extra', { optional: true }),
  ];
  const good = { a: 'checked', apple: 'waiting', app: 'waiting' };
  const text = (/** @type {unknown} */ value) => JSON.stringify({ steps: value });
  const check = (/** @type {unknown} */ value) =>
    checkRecord(parseRecord(text(value), PATH), steps, PATH, null);

  it('gives the steps that wait, and for whom, also through what they need', () => {
    assert.deepEqual(
      check(good).map((w) => [w.step.id, w.waitsFor]),
      [
        ['apple', 'Apple'],
        ['app', 'Apple'],
      ],
    );
    assert.deepEqual(check({ a: 'confirmed', apple: 'confirmed', app: 'confirmed' }), []);
  });

  it('tells apart a file that is missing, unreadable, wrong, and short of a step', () => {
    fails(() => parseRecord(null, PATH), 'missing');
    for (const bad of ['', '{', 'null', '[]', '{}', '{"steps":[]}', '{"steps":null}'])
      fails(() => parseRecord(bad, PATH), 'unreadable');
    fails(() => parseRecord('{"steps":{},"more":1}', PATH), 'unreadable');
    for (const state of ['done', '', null, true, 1, ['checked']])
      fails(() => parseRecord(text({ ...good, a: state }), PATH), 'state', ['a']);
    fails(() => check({}), 'incomplete', ['a', 'apple', 'app']);
    fails(() => check({ a: 'checked', apple: 'confirmed' }), 'incomplete', ['app']);
    // A name that every object has isn't a step that's there.
    fails(
      () => checkRecord(parseRecord(text({}), PATH), [step('constructor')], PATH, null),
      'incomplete',
    );
  });

  it('reads a file that is there, and never takes a broken one for a missing one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-record-'));
    try {
      fails(() => readRecord(join(dir, 'none.json'), PATH), 'missing');
      fails(() => readRecord(dir, PATH), 'unreadable');
      writeFileSync(join(dir, 'x.json'), text(good));
      assert.deepEqual(readRecord(join(dir, 'x.json'), PATH), good);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a state that the step cannot have', () => {
    fails(() => check({ ...good, a: 'waiting' }), 'state', ['a']);
    fails(() => check({ ...good, a: 'finishing' }), 'state', ['a']);
    fails(() => check({ ...good, apple: 'checked', app: 'confirmed' }), 'state', ['apple']);
    // It waits only as long as what it needs does.
    fails(() => check({ ...good, apple: 'confirmed' }), 'state', ['app']);
  });

  it('never takes a list without steps for one that is done', () => {
    assert.throws(() => checkRecord({}, [], PATH, null), /none for the release/);
    assert.throws(
      () => makeRecord({ steps: [], check: null, before: {}, settings: null }),
      /none for the release/,
    );
  });

  it('is only ever in a cycle’s own folder', () => {
    assert.equal(setupPath('v1'), PATH);
    for (const bad of ['', '../x', 'a/b', 'V1'])
      assert.throws(() => setupPath(bad), /isn't a cycle/);
    assert.deepEqual([specBranch('v1'), specBranch('sort')], ['factory/spec', 'factory/spec-sort']);
  });
});

describe('making the record', () => {
  const steps = [
    step('a', { verify }),
    step('b', { verify: { ...verify, pendingIf } }),
    step('word', { needs: ['a'] }),
    step('apple', { waitsFor: 'Apple' }),
    step('app', { needs: ['apple'] }),
    step('sale', { needs: ['app'], verify }),
    step('later', { for: 'operate' }),
    step('extra', { optional: true }),
  ];
  const ok = answers({ a: 'ok', b: 'warn', sale: 'missing' });
  /** @param {Partial<Parameters<typeof makeRecord>[0]>} more */
  const make = (more) => makeRecord({ steps, check: ok, before: {}, settings: null, ...more });

  it('records a check that passed, and leaves out what is not done', () => {
    const made = make({});
    assert.deepEqual(made.states, { a: 'checked', b: 'checked' });
    assert.deepEqual([made.done, made.next?.step.id], [false, 'word']);
    assert.deepEqual(
      made.results.map((r) => r.step.id),
      ['a', 'b', 'word', 'apple', 'app', 'sale'],
    );
    assert.equal(make({ check: answers({ a: 'ok', b: 'pending' }) }).states.b, 'finishing');
  });

  it('never takes over an earlier check', () => {
    const made = make({ check: answers({}), before: { a: 'checked', b: 'finishing' } });
    assert.deepEqual([made.states, made.next?.step.id], [{}, 'a']);
  });

  it('confirms only what the owner says and no command can check, and keeps it', () => {
    const made = make({ confirm: 'word' });
    assert.equal(made.states.word, 'confirmed');
    assert.equal(make({ before: made.states }).states.word, 'confirmed');
    // Nothing else makes a step like it done.
    assert.ok(!('word' in make({ before: { word: 'checked' } }).states));
    assert.throws(() => make({ confirm: 'a' }), RefusedError);
    assert.throws(() => make({ confirm: 'a', check: answers({}) }), /checked by a command here/);
    for (const id of ['later', 'extra', 'nope'])
      assert.throws(() => make({ confirm: id }), /isn't a step that this product's release needs/);
  });

  it('confirms no step before what it needs', () => {
    assert.throws(() => make({ confirm: 'word', check: answers({}) }), /comes after a: do that/);
    assert.throws(
      () => make({ confirm: 'app', before: { apple: 'waiting' } }),
      /"app" comes after apple/,
    );
  });

  it('lets a step wait only once that is said, and what needs it with it', () => {
    const before = make({ confirm: 'word' }).states;
    assert.equal(make({ before }).next?.step.id, 'apple');
    const made = make({ before, waiting: 'apple' });
    assert.deepEqual(
      [made.states.apple, made.states.app, made.states.sale],
      ['waiting', 'waiting', 'waiting'],
    );
    assert.deepEqual([made.done, made.next, made.note], [true, null, null]);
    assert.deepEqual(
      made.waiting.map((w) => [w.step.id, w.waitsFor]),
      ['apple', 'app', 'sale'].map((id) => [id, 'Apple']),
    );
    assert.deepEqual(checkRecord(made.states, steps, PATH, null).length, 3);
    // It still waits the next time, and a file that says so for another step is not believed.
    assert.deepEqual(make({ before: made.states }).states, made.states);
    assert.ok(!('word' in make({ before: { word: 'waiting' } }).states));
    for (const id of ['word', 'app']) assert.throws(() => make({ waiting: id }), /nobody else/);
  });

  it('gives what waited as the next step, once what it needs is done', () => {
    const waits = make({ before: make({ confirm: 'word' }).states, waiting: 'apple' }).states;
    const made = make({ before: waits, confirm: 'apple' });
    assert.deepEqual([made.done, made.next?.step.id], [false, 'app']);
    assert.ok(!('app' in made.states) && !('sale' in made.states));
  });

  it('asks again for a step that may wait by itself, when it only waited for another', () => {
    const list = [
      step('api', { waitsFor: 'Apple' }),
      step('project'),
      step('keys', { waitsFor: 'Apple', needs: ['api', 'project'] }),
    ];
    const on = (/** @type {object} */ more) =>
      makeRecord({ steps: list, check: null, before: {}, settings: null, ...more });
    const first = on({ before: { project: 'confirmed' }, waiting: 'api' }).states;
    assert.equal(first.keys, 'waiting');
    const api = on({ before: first, confirm: 'api' });
    assert.deepEqual([api.done, api.next?.step.id], [false, 'keys']);
    // Tried, and it failed: now it's said of the step itself, and it stays.
    const failed = on({ before: api.states, waiting: 'keys' });
    assert.equal(failed.done, true);
    assert.equal(on({ before: failed.states }).states.keys, 'waiting');
    // It can't be left waiting while the owner's own part is open.
    assert.throws(
      () => on({ before: { api: 'confirmed' }, waiting: 'keys' }),
      /comes after project/,
    );
  });

  it('lets a check that fails win over what was confirmed in a cloud session, and says so', () => {
    const before = makeRecord({
      steps,
      check: null,
      before: {},
      settings: null,
      confirm: 'a',
    }).states;
    assert.deepEqual(before, { a: 'confirmed' });
    assert.deepEqual(make({ before }).states.a, 'checked');
    const made = make({ before, check: answers({}) });
    assert.ok(!('a' in made.states));
    assert.equal(made.next?.step.id, 'a');
    assert.match(made.messages.join(), /a was confirmed, but its check fails here/);
  });

  it('where nothing can be checked, goes on one confirmed step at a time', () => {
    /** @type {import('../../plugins/factory/scripts/lib/setup-record.mjs').States} */
    let before = {};
    /** @type {string[]} */
    const order = [];
    for (;;) {
      const made = makeRecord({ steps, check: null, before, settings: null });
      if (!made.next) break;
      order.push(made.next.step.id);
      before = makeRecord({
        steps,
        check: null,
        before,
        settings: null,
        confirm: made.next.step.id,
      }).states;
    }
    assert.deepEqual(order, ['a', 'b', 'word', 'apple', 'app', 'sale']);
    assert.ok(Object.values(before).every((state) => state === 'confirmed'));
  });

  it('where nothing can be checked, keeps what a computer checked, and makes no new check', () => {
    const on = (/** @type {object} */ more) =>
      makeRecord({ steps, check: null, before: {}, settings: null, ...more });
    const made = on({ before: { a: 'checked', b: 'finishing', word: 'checked' } });
    // `word` has no command, so no computer can have checked it.
    assert.deepEqual(made.states, { a: 'checked', b: 'finishing' });
    assert.equal(made.next?.step.id, 'word');
    for (const r of made.results.slice(0, 2)) assert.match(r.note ?? '', /earlier on a computer/);
    assert.equal(on({ before: { a: 'checked' }, confirm: 'a' }).states.a, 'checked');
    assert.equal(on({ before: { a: 'checked' }, confirm: 'b' }).states.b, 'confirmed');
    // On a computer it's checked again.
    assert.ok(!('a' in make({ before: made.states, check: answers({}) }).states));
  });

  it('ends the waiting of a step by itself once its check passes on a computer', () => {
    const list = [step('store', { waitsFor: 'Apple', verify })];
    const on = (/** @type {object} */ more) =>
      makeRecord({ steps: list, check: answers({}), before: {}, settings: null, ...more });
    const { states } = on({ waiting: 'store' });
    assert.deepEqual(on({ before: states }).states, { store: 'waiting' });
    assert.deepEqual(on({ before: states, check: answers({ store: 'ok' }) }).states, {
      store: 'checked',
    });
  });

  describe('a step that gives a value for the settings', () => {
    const ID = '0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f';
    const list = [
      step('apple', { waitsFor: 'Apple' }),
      step('app', { needs: ['apple'], gives: 'mobile.ascApp' }),
      step('project', { gives: 'mobile.expoProject' }),
      step('auto', { gives: 'mobile.expoProject', verify }),
    ];
    const app = (/** @type {string} */ expoProject, /** @type {string} */ ascApp) => ({
      ...{ name: 'demo', owner: 'o', factoryRepo: 'f/f', platforms: ['mobile'] },
      mobile: { id: 'com.example.demo', stores: ['ios'], expoProject, ascApp },
    });
    const all =
      /** @type {import('../../plugins/factory/scripts/lib/setup-record.mjs').States} */ ({
        ...{ apple: 'confirmed', app: 'confirmed', project: 'confirmed', auto: 'checked' },
      });
    const on = (/** @type {any} */ settings, /** @type {object} */ more = {}) =>
      makeRecord({ steps: list, check: answers({ auto: 'ok' }), before: all, settings, ...more });

    it('is done only once the value is there, checked or confirmed', () => {
      assert.equal(on(app(ID, '123')).done, true);
      assert.deepEqual(checkRecord(all, list, PATH, app(ID, '123')), []);
      for (const settings of [app('', ''), null]) {
        const made = on(settings);
        assert.deepEqual([made.done, made.states], [false, { apple: 'confirmed' }]);
        assert.equal(made.next?.step.id, 'app');
        const said = made.messages.join('\n');
        assert.match(said, /project isn't done: .*project ID from Expo \(mobile\.expoProject\)/);
        assert.match(said, /app isn't done: .*Apple ID.*\(mobile\.ascApp\)/);
        assert.match(said, /Claude writes it there, on the spec PR's branch/);
        fails(() => checkRecord(all, list, PATH, settings), 'value', ['app', 'project', 'auto']);
      }
      assert.equal(on(app('', '123'), { confirm: 'project' }).next?.step.id, 'project');
    });

    it('is not done with a value that the release would refuse', () => {
      for (const settings of [app('demo', '123'), app(ID, 'x1')])
        assert.equal(on(settings).done, false);
      fails(() => checkRecord(all, list, PATH, app('demo', '123')), 'value', ['project', 'auto']);
    });

    it('may wait without one', () => {
      const made = on(app(ID, ''), { before: {}, waiting: 'apple', confirm: 'project' });
      assert.deepEqual([made.states.app, made.done], ['waiting', true]);
      assert.equal(checkRecord(made.states, list, PATH, app(ID, '')).length, 2);
    });

    it('is told in plain words for every field that a step of the plugin gives', () => {
      for (const s of allSteps().filter((x) => x.gives)) {
        const { messages } = makeRecord({
          ...{ steps: [{ ...s, needs: [] }], check: null, before: {} },
          ...{ settings: app('', ''), confirm: s.id },
        });
        assert.match(
          messages.join(),
          /has no (project ID from Expo|number from Apple for the app)/,
          s.id,
        );
      }
    });
  });
});

describe('the steps of a release', () => {
  const steps = allSteps();
  /** @param {string[]} platforms @param {string[]} [stores] */
  const of = (platforms, stores) =>
    releaseSteps(
      selectSteps(steps, {
        ...{ scope: 'product', platforms, ...(stores ? { stores } : {}) },
        values: { repo: 'o/demo', name: 'demo', pluginRoot: '/p', branch: specBranch('v1') },
      }),
    );
  const byId = (/** @type {Step[]} */ list, /** @type {string} */ id) =>
    list.find((s) => s.id === id);

  it('are marked for every kind of product, each after what it needs', () => {
    const repo = [
      ...['develop-branch', 'labels', 'protect-repo', 'production-environment', 'secret-scanning'],
    ];
    assert.deepEqual(
      of(['extension']).map((s) => s.id),
      repo,
    );
    for (const list of [of(['web']), of(['mobile']), of(['mobile'], ['ios'])]) {
      const ids = list.map((s) => s.id);
      for (const id of repo) assert.ok(ids.includes(id), id);
      for (const s of list)
        for (const need of s.needs ?? [])
          assert.ok(ids.includes(need) && ids.indexOf(need) < ids.indexOf(s.id), `${s.id} ${need}`);
    }
    // Every step says what it's for, so none is left out by mistake.
    for (const s of steps.filter((x) => x.scope === 'product' && !x.optional))
      assert.ok(s.for, s.id);
  });

  it('wait for Apple and Google only where those must act, and give their values', () => {
    const app = of(['mobile']);
    assert.deepEqual(
      app.filter((s) => s.waitsFor).map((s) => [s.id, s.waitsFor]),
      [
        ['apple-developer', 'Apple'],
        ['google-account', 'Google'],
        ['apple-api-access', 'Apple'],
        ['ios-signing-keys', 'Apple'],
      ],
    );
    assert.deepEqual(
      app.filter((s) => s.gives).map((s) => [s.id, s.gives]),
      [
        ['expo-project', 'mobile.expoProject'],
        ['apple-app', 'mobile.ascApp'],
      ],
    );
    for (const s of of(['web'])) assert.ok(!s.waitsFor && !s.gives, s.id);
    // Only Operate reads Sentry with it, for an app.
    assert.ok(!byId(app, 'app-sentry-read-token'));
  });

  it('make the iOS keys from the branch of the spec PR, and afterwards from develop', () => {
    const keys = byId(of(['mobile']), 'ios-signing-keys');
    assert.match(keys?.command ?? '', /git clone --branch factory\/spec https:/);
    assert.match(keys?.do ?? '', /from its branch factory\/spec,/);
    assert.deepEqual(keys?.needs, ['expo-project', 'apple-api-access']);
    const later = selectSteps(steps, {
      ...{ scope: 'product', platforms: ['mobile'] },
      values: { repo: 'o/demo', name: 'demo', pluginRoot: '/p' },
    });
    assert.match(byId(later, 'ios-signing-keys')?.command ?? '', /--branch develop /);
  });

  it('make the iOS keys from the branch as it is now at each try, or stop', () => {
    const command = byId(of(['mobile']), 'ios-signing-keys')?.command ?? '';
    const dir = mkdtempSync(join(tmpdir(), 'factory-keys-'));
    try {
      const windows = process.platform === 'win32';
      const origin = join(dir, 'origin');
      const git = (/** @type {string[]} */ ...args) =>
        execFileSync('git', [
          '-C',
          origin,
          '-c',
          'user.name=x',
          '-c',
          'user.email=x@x.test',
          ...args,
        ]);
      mkdirSync(join(origin, 'apps', 'mobile'), { recursive: true });
      const commit = (/** @type {string} */ text) => {
        writeFileSync(join(origin, 'apps', 'mobile', 'id.txt'), text);
        git('add', '-A');
        git('commit', '-q', '-m', text);
      };
      git('init', '-q', '-b', 'factory/spec');
      commit('one');
      // pnpm and npx write down what they find; git is the real one, with this folder for GitHub.
      const tools = join(dir, 'tools');
      mkdirSync(tools);
      const log = join(dir, 'log');
      const stub = join(dir, 'stub.cjs');
      writeFileSync(
        stub,
        `const fs = require('node:fs');
const [tool, ...args] = process.argv.slice(2);
const at = tool === 'npx' ? 'id.txt' : 'apps/mobile/id.txt';
fs.appendFileSync(${JSON.stringify(log)}, [tool, ...args, fs.readFileSync(at, 'utf8')].join(' ') + '\\n');
`,
      );
      for (const tool of ['pnpm', 'npx']) {
        const file = join(tools, windows ? `${tool}.cmd` : tool);
        const node = process.execPath;
        writeFileSync(
          file,
          windows
            ? `@"${node}" "${stub}" ${tool} %*\r\n`
            : `#!/bin/sh\nexec "${node}" "${stub}" ${tool} "$@"\n`,
        );
        chmodSync(file, 0o755);
      }
      const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
      const env = {
        ...process.env,
        [pathKey]: `${tools}${delimiter}${process.env[pathKey]}`,
        ...{ GIT_CONFIG_COUNT: '1', GIT_CONFIG_VALUE_0: 'https://github.com/o/demo.git' },
        GIT_CONFIG_KEY_0: `url.${origin.replaceAll('\\', '/')}.insteadOf`,
      };
      const shells = [
        ...(windows
          ? [['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'run.ps1']]
          : []),
        ['sh', 'run.sh'],
      ].filter(([name]) => !spawnSync(name, [name === 'sh' ? '-c' : '-Help', ':'], { env }).error);
      assert.ok(shells.length);
      for (const [k, [shell, ...args]] of shells.entries()) {
        const home = join(dir, `home${k}`);
        mkdirSync(home);
        for (const file of ['run.ps1', 'run.sh']) writeFileSync(join(home, file), `${command}\n`);
        const run = () => {
          rmSync(log, { force: true });
          spawnSync(shell, args, { cwd: home, env, encoding: 'utf8' });
          return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
        };
        for (const text of [`first${k}`, `second${k}`]) {
          commit(text);
          assert.deepEqual(run(), [
            `pnpm install --frozen-lockfile ${text}`,
            `npx eas-cli@28.5.0 credentials --platform ios ${text}`,
          ]);
        }
        git('branch', '-m', 'factory/spec', 'gone');
        assert.deepEqual(run(), [], shell);
        git('branch', '-m', 'gone', 'factory/spec');
        // What was there stays there.
        const copies = readdirSync(home).filter((f) => f.startsWith('demo-ios-keys-'));
        assert.ok(copies.length >= 2 && existsSync(join(home, 'run.sh')));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("are one page each for an app's owner, in commands that PowerShell 5.1 runs too", () => {
    for (const s of of(['mobile']).filter((x) => x.who === 'you')) {
      assert.match(s.link ?? '', /^https:\/\/[^/]+\/./, s.id);
      const bare = (s.command ?? '').replace(/"[^"]*"/g, '""');
      assert.doesNotMatch(bare, /&&|\|\||,|(^|\s)@|[<>]/, s.id);
      assert.doesNotMatch(bare, /(^|; )(npm|npx|pnpm) /, s.id);
      // What both shells would read inside the quotes.
      assert.doesNotMatch(s.command ?? '', /[$`!\\]/, s.id);
    }
    const text = JSON.stringify(steps);
    assert.doesNotMatch(text, /event:read|project:read/);
    for (const how of ['do', 'browser'])
      assert.match(
        /** @type {any} */ (byId(steps, 'app-sentry-read-token'))[how],
        /"Issue & Event" and "Project" on Read/,
      );
  });
});

describe('setup-check --record', () => {
  /** @type {string[]} */
  const made = [];
  after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  const LABELS = ['task', 'ready', 'blocked', 'spec', 'release'].map((l) => `factory:${l}`);
  const SECRETS = ['RAILWAY_TOKEN', 'SENTRY_AUTH_TOKEN', 'SENTRY_READ_TOKEN', 'EXPO_TOKEN'];
  // In every answer, so that none of them can be printed without the test seeing it.
  const HIDDEN = 'hidden-value';

  /**
   * A product's folder, and a computer where every check passes but those in `broken`.
   * @param {object} settings @param {RegExp} [broken] of a command's line
   */
  const setting = (settings, broken) => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-record-'));
    made.push(dir);
    const root = join(dir, 'demo');
    const tools = join(dir, 'tools');
    for (const folder of [join(root, '.git'), join(root, '.factory'), join(root, 'apps'), tools])
      mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(root, '.factory', 'product.json'),
      JSON.stringify({ name: 'demo', owner: 'o', factoryRepo: 'f/f', ...settings }),
    );
    const log = join(dir, 'log');
    const names = (/** @type {string[]} */ list) =>
      JSON.stringify([...list, HIDDEN].map((name) => ({ name })));
    // One program stands for every tool, and writes down each command.
    const stub = join(dir, 'stub.mjs');
    writeFileSync(
      stub,
      `import { appendFileSync } from 'node:fs';
const line = process.argv.slice(2).join(' ');
appendFileSync(${JSON.stringify(log)}, line + '\\n');
const broken = ${broken ?? 'null'};
if (broken?.test(line)) process.exit(1);
const answers = [
  [/label list/, ${JSON.stringify(names(LABELS))}],
  [/rulesets/, ${JSON.stringify(names(['factory-main', 'factory-develop']))}],
  [/secret list/, ${JSON.stringify(names(SECRETS))}],
  [/variable list/, ${JSON.stringify(names(['SENTRY_ORG', 'SENTRY_PROJECT']))}],
  [/push_protection/, 'enabled'],
  [/sentry\\.config/, '{"dsn": "https://${HIDDEN}"}'],
  [/variable get/, 'https://${HIDDEN}'],
  [/railway status/, '{"name":"demo"}'],
  [/railway open/, 'https://railway.com/project/1a2b'],
];
console.log(answers.find(([of]) => of.test(line))?.[1] ?? '${HIDDEN}');
`,
    );
    const gh = join(dir, 'gh.mjs');
    writeFileSync(gh, `process.argv.splice(2, 0, 'gh');\nawait import('./stub.mjs');\n`);
    for (const tool of ['railway', 'node']) {
      const windows = process.platform === 'win32';
      const file = join(tools, windows ? `${tool}.cmd` : tool);
      writeFileSync(
        file,
        windows
          ? `@"${process.execPath}" "${stub}" ${tool} %*\r\n`
          : `#!/bin/sh\nexec "${process.execPath}" "${stub}" ${tool} "$@"\n`,
      );
      chmodSync(file, 0o755);
    }
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const env = {
      ...process.env,
      ...{ CLAUDE_CODE_REMOTE: '', FACTORY_GH_REST: '', FACTORY_GH_BIN: gh },
      ...{ FACTORY_HOME: join(dir, 'home'), [pathKey]: tools },
    };
    const file = join(root, ...PATH.split('/'));
    return {
      ...{ dir, root, file },
      /** @param {string[]} args @param {{ cloud?: boolean, cwd?: string }} [where] */
      run: (args, { cloud = false, cwd = root } = {}) =>
        spawnSync(process.execPath, [CLI, '--product', 'o/demo', ...args], {
          ...{ cwd, encoding: 'utf8' },
          env: cloud ? { ...env, CLAUDE_CODE_REMOTE: 'true', FACTORY_GH_BIN: '' } : env,
        }),
      /** @param {string[]} args */
      start: (args) =>
        spawn(process.execPath, [CLI, '--product', 'o/demo', ...args], { cwd: root, env }),
      states: () => JSON.parse(readFileSync(file, 'utf8')).steps,
      ran: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
      files: () =>
        readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter((f) => f.isFile())
          .map((f) => join(f.parentPath, f.name))
          .filter((f) => f !== log)
          .sort(),
    };
  };
  const mobile = {
    platforms: ['mobile'],
    mobile: {
      ...{ id: 'com.example.demo', stores: ['ios'], ascApp: '' },
      expoProject: '0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f',
    },
  };
  const WEB = ['--platforms', 'web', '--record', 'v1'];
  const APP = ['--platforms', 'mobile', '--record', 'v1'];

  it('writes the file, exits 1 with the next step, and 0 once it is done', () => {
    const at = setting({ platforms: ['web', 'api'] });
    const first = at.run([...WEB, '--json']);
    assert.equal(first.status, 1, first.stderr);
    const json = JSON.parse(first.stdout);
    assert.equal(json.next.id, 'railway-github-app');
    assert.ok(json.next.do && json.next.link && json.next.see);
    assert.match(
      json.next.confirm,
      /setup-check\.mjs" --product o\/demo --platforms web --record v1 --confirm railway-github-app$/,
    );
    assert.equal(at.states()['railway-account'], 'checked');
    assert.ok(!('railway-github-app' in at.states()));
    assert.ok(!('operate-files' in at.states()) && !('custom-domain' in at.states()));
    assert.match(at.run(WEB).stdout, /Result: not done yet\.\n\nNext step: railway-github-app\n/);

    const done = at.run([...WEB, '--confirm', 'railway-github-app']);
    assert.equal(done.status, 0, done.stdout);
    assert.match(done.stdout, /Result: all done\.\n$/);
    assert.equal(at.states()['railway-github-app'], 'confirmed');
    const states = Object.entries(at.states()).filter(([, state]) => state !== 'checked');
    assert.deepEqual(states, [['railway-github-app', 'confirmed']]);
    assert.ok(readFileSync(at.file, 'utf8').endsWith('}\n'));
  });

  it('runs only commands that read, and prints nothing that they say', () => {
    for (const [settings, args] of /** @type {const} */ ([
      [{ platforms: ['web'] }, WEB],
      [mobile, APP],
    ])) {
      const at = setting(settings);
      const before = at.files();
      const outs = [at.run(args), at.run([...args, '--json'])];
      const ran = at.ran();
      assert.ok(ran.length > 10);
      const reads = [
        /^gh (secret|label|variable) list .*--json name$/,
        /^gh variable get (STAGING_URL|PRODUCTION_URL|SENTRY_ORG) --repo o\/demo$/,
        /^gh api (-H \S+ \S+ )?repos\/o\/demo(\/\S+)?( --jq \S+)?$/,
        /^railway (whoami|status --json|open --print)$/,
        /^railway config plan --environment (staging|production) --detailed-exit-code$/,
        /^node \S*preview-web\.mjs --repo o\/demo --timeout 0$/,
      ];
      for (const line of ran)
        assert.ok(
          reads.some((r) => r.test(line)),
          line,
        );
      for (const { stdout, stderr } of outs) assert.ok(!`${stdout}${stderr}`.includes(HIDDEN));
      assert.ok(!readFileSync(at.file, 'utf8').includes(HIDDEN));
      assert.deepEqual(at.files(), [...before, at.file].sort());
    }
    // And of every step that a product can have, whatever this computer's answers led to.
    for (const s of allSteps().filter((x) => x.scope === 'product'))
      for (const c of [s.verify, s.verify?.pendingIf])
        assert.doesNotMatch(
          c?.run.join(' ') ?? '',
          /secret (set|get|delete)|variables? --|token|\.env\b| -(X|f|F) |--method/,
          s.id,
        );
  });

  it('lets an app’s step wait once that is said, and names whom it waits for', () => {
    const at = setting(mobile);
    const json = (/** @type {string[]} */ ...args) =>
      JSON.parse(at.run([...APP, ...args, '--json']).stdout);
    const first = json();
    assert.equal(first.next.id, 'apple-developer');
    assert.match(first.next.waiting, /--record v1 --waiting apple-developer$/);
    assert.match(at.run(APP).stdout, /or, while it waits for Apple: node .* --waiting apple-dev/);
    assert.equal(json('--waiting', 'apple-developer').next.id, 'expo-account');
    for (const id of ['expo-account', 'expo-project']) json('--confirm', id);
    const last = at.run([...APP, '--confirm', 'app-sentry-upload', '--json']);
    assert.equal(last.status, 0, last.stdout);
    const { waiting, next, steps } = JSON.parse(last.stdout);
    assert.equal(next, null);
    assert.deepEqual(
      waiting.map((/** @type {any} */ w) => [w.id, w.waitsFor, w.gives]),
      [
        ['apple-developer', 'Apple', null],
        ['apple-app-id', 'Apple', null],
        ['apple-app', 'Apple', 'mobile.ascApp'],
        ['apple-api-access', 'Apple', null],
        ['ios-signing-keys', 'Apple', null],
        ['apple-testers', 'Apple', null],
      ],
    );
    // Each says how it ends: what to see, where, and the command for the owner's word.
    for (const w of waiting) {
      assert.match(w.link, /^https:/);
      assert.ok(w.see);
      assert.match(w.confirm, new RegExp(`--record v1 --confirm ${w.id}$`));
    }
    const text = at.run(APP).stdout;
    assert.match(
      text,
      /\n\napple-developer waits for Apple\n {3}see: https:.*\n {3}when it's done: .*\n {3}then confirm: node .* --confirm apple-developer\n/,
    );
    assert.match(text, /\napple-app waits for Apple, after apple-app-id\n/);
    // Only the store in the settings, without --stores.
    assert.ok(!steps.some((/** @type {any} */ s) => s.id.startsWith('google')));
    assert.match(at.run(APP).stdout, /nothing is left to do now\. Still waiting: apple-developer/);
    assert.equal(at.run([...APP, '--waiting', 'expo-token']).status, 2);
  });

  it('in a cloud session runs nothing, and takes each step from the owner, one by one', () => {
    const at = setting({ ...mobile, mobile: { ...mobile.mobile, stores: ['android'] } });
    const before = at.files();
    /** @type {string[]} */
    const order = [];
    let out = at.run([...APP, '--json'], { cloud: true });
    for (let json = JSON.parse(out.stdout); json.next; json = JSON.parse(out.stdout)) {
      assert.equal(out.status, 1);
      assert.match(json.next.confirm, new RegExp(`--record v1 --confirm ${json.next.id}$`));
      order.push(json.next.id);
      out = at.run([...APP, '--confirm', json.next.id, '--json'], { cloud: true });
      assert.ok(order.length < 40, order.join());
    }
    assert.equal(out.status, 0);
    assert.deepEqual(Object.keys(at.states()).sort(), [...order].sort());
    assert.deepEqual([...new Set(Object.values(at.states()))], ['confirmed']);
    assert.deepEqual(at.ran(), []);
    assert.deepEqual(at.files(), [...before, at.file].sort());
    assert.match(at.run(APP, { cloud: true }).stdout, /Nothing was checked: a cloud session can't/);
  });

  it('asks for the value that a step gives, by its name, before it is done', () => {
    const at = setting({ ...mobile, mobile: { ...mobile.mobile, expoProject: '' } });
    const go = (/** @type {string[]} */ ...args) => at.run([...APP, ...args]);
    go('--waiting', 'apple-developer');
    go('--confirm', 'expo-account');
    const out = go('--confirm', 'expo-project');
    assert.equal(out.status, 1);
    assert.match(out.stdout, /\.factory\/product\.json has no project ID from Expo/);
    assert.match(out.stdout, /\n\nNext step: expo-project/);
    assert.ok(!('expo-project' in at.states()));
  });

  it('keeps in a cloud session what a computer checked, and says so', () => {
    const at = setting({ platforms: ['web'] });
    at.run(WEB);
    const before = at.states();
    const out = at.run([...WEB, '--confirm', 'railway-github-app'], { cloud: true });
    assert.equal(out.status, 0, out.stdout);
    assert.match(out.stdout, /✅ labels — checked, earlier on a computer\n/);
    assert.deepEqual(at.states(), { ...before, 'railway-github-app': 'confirmed' });
  });

  it('keeps every answer of runs at the same time', async () => {
    const at = setting(mobile);
    const ids = ['apple-developer', 'expo-account'];
    await Promise.all(
      ids.map(
        (id) =>
          new Promise((resolve) => {
            at.start([...APP, '--confirm', id]).on('close', resolve);
          }),
      ),
    );
    for (const id of ids) assert.equal(at.states()[id], 'confirmed', id);
    // One that holds the lock is waited for, and nothing is written without it.
    const lock = join(at.root, '.factory', 'setup.lock');
    writeFileSync(lock, JSON.stringify({ pid: process.pid }));
    const late = at.run([...APP, '--confirm', 'expo-project']);
    assert.equal(late.status, 4, late.stdout);
    assert.match(late.stderr, /Another run .*Nothing was written/);
    assert.ok(!('expo-project' in at.states()));
  });

  it('warns when nothing says what the product is, and refuses an app or an extension then', () => {
    const at = setting({});
    rmSync(join(at.root, '.factory', 'product.json'));
    assert.match(at.run(WEB).stdout, /no \.factory\/product\.json.*only --platforms says/);
    assert.match(JSON.parse(at.run([...WEB, '--json']).stdout).messages.join(), /only --platforms/);
    // Neither was ever made without it.
    for (const platform of ['mobile', 'extension']) {
      const out = at.run(['--platforms', platform, '--record', 'v2']);
      assert.equal(out.status, 2, out.stdout);
      assert.match(out.stderr, /product\.json/);
    }
    // One from before it said the platforms warns too.
    assert.match(setting({}).run(WEB).stdout, /only --platforms says/);
  });

  it('lets the check win on a computer over what a cloud session recorded', () => {
    const at = setting({ platforms: ['web'] }, /rulesets/);
    for (const id of ['develop-branch', 'protect-repo'])
      at.run([...WEB, '--confirm', id], { cloud: true });
    assert.equal(at.states()['protect-repo'], 'confirmed');
    const out = at.run(WEB);
    assert.equal(out.status, 1);
    assert.match(out.stdout, /protect-repo was confirmed, but its check fails here/);
    assert.match(out.stdout, /\n\nNext step: protect-repo\n/);
    assert.ok(!('protect-repo' in at.states()));
    assert.equal(at.states()['develop-branch'], 'checked');
  });

  it('writes nothing over a record or settings that it cannot read', () => {
    for (const bad of ['{', '{"steps":{"labels":"done"}}', '']) {
      const at = setting({ platforms: ['web'] });
      at.run(WEB);
      writeFileSync(at.file, bad);
      const out = at.run(WEB);
      assert.equal(out.status, 4, out.stdout);
      assert.match(out.stderr, /setup\.json .*Nothing was written/);
      assert.equal(readFileSync(at.file, 'utf8'), bad);
    }
    const at = setting({ platforms: 'web' });
    assert.equal(at.run(WEB).status, 4);
    assert.ok(!existsSync(at.file));
  });

  it('refuses what would leave steps out, or write elsewhere', () => {
    const at = setting({ ...mobile, mobile: { ...mobile.mobile, stores: ['ios', 'android'] } });
    for (const args of [
      ['--platforms', 'extension', '--record', 'v1'],
      [...APP, '--stores', 'ios'],
      ['--platforms', 'phone', '--record', 'v1'],
      ['--record', 'v1'],
      ['--platforms', 'mobile', '--record', '../v1'],
      ['--platforms', 'mobile', '--record', ''],
      [...APP, '--confirm', 'expo-account', '--waiting', 'apple-developer'],
      [...APP, '--confirm', 'expo-token'],
      [...APP, '--confirm', 'expo-account', '--confirm', 'apple-developer'],
      [...APP, '--record', 'v2'],
      [...APP, '--confirm', ''],
      ['--platforms', 'mobile', '--waiting', 'apple-developer'],
    ])
      assert.equal(at.run(args).status, 2, args.join(' '));
    assert.equal(at.run(APP, { cwd: at.dir }).status, 2);
    writeFileSync(
      join(at.root, '.factory', 'product.json'),
      JSON.stringify({ name: 'other', owner: 'o', factoryRepo: 'f/f', ...mobile }),
    );
    assert.match(at.run(APP).stderr, /another product's/);
    assert.ok(!existsSync(at.file));
    // From a folder inside the repo it's still the repo's own file.
    const inside = setting({ platforms: ['web'] });
    inside.run(WEB, { cwd: join(inside.root, 'apps') });
    assert.ok(existsSync(inside.file));
  });
});

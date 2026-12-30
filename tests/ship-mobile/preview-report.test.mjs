// @ts-check
// Cycle 3, R2.2: the mobile template's preview-report.mjs, with a stand-in for the device and Maestro.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';
import {
  main,
  readFlow,
  readFlows,
  readLog,
  run,
  runFlows,
} from '../../plugins/factory/templates/mobile/apps/mobile/scripts/preview-report.mjs';

const APP = 'com.example.player';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const OTHER = 'f'.repeat(40);
const started = `factory:app {"sha":"${SHA}"}`;
/** A smoke flow that names some screens and looks for each. @param {string} screens */
const flow = (screens) =>
  [
    `# screens: ${screens}`,
    'appId: x',
    'tags:',
    '  - smoke',
    '---',
    '- launchApp',
    ...screens.split(', ').flatMap((id) => ['- assertVisible:', `    id: ${id}`]),
    '',
  ].join('\n');

/**
 * A device whose app logs `log` during each flow.
 * @param {{ platform?: string, log?: string | ((flow: string) => string), fails?: string[],
 *   gone?: boolean, broken?: string[], crash?: string, reports?: string }} options  `broken`: commands that fail, such as 'logcat -d'
 */
function phone({
  log = started,
  fails = [],
  gone = false,
  broken = [],
  crash = '',
  reports = '',
} = {}) {
  /** @type {string[]} */
  const calls = [];
  let current = '';
  /** @param {string} command @param {string[]} args */
  const exec = (command, args) => {
    const line = [command, ...args].join(' ');
    calls.push(line);
    if (broken.some((b) => line.includes(b))) return { ok: false, out: '' };
    if (command === 'maestro') {
      current = /([\w-]+)\.ya?ml$/.exec(line)?.[1] ?? '';
      return { ok: !fails.includes(current), out: '' };
    }
    if (line.includes('pidof')) return { ok: !gone, out: gone ? '' : '4242\n' };
    if (line.includes('launchctl')) {
      const pid = gone ? '-' : '4242';
      return {
        ok: true,
        out: `PID\tStatus\tLabel\n${pid}\t0\tUIKitApplication:${APP}[ab12][rb]\n`,
      };
    }
    if (line.includes('dumpsys window'))
      return { ok: true, out: '  mCurrentFocus=Window{1 u0 Not Responding}\n  mFocusedApp=null\n' };
    if (line.includes('-b crash -d')) return { ok: true, out: crash };
    if (line.includes('Unhandled JS Exception')) return { ok: true, out: crash };
    if (command === 'find') return { ok: true, out: reports };
    if (line.includes('logcat -d') || line.includes('log show')) {
      return { ok: true, out: typeof log === 'string' ? log : log(current) };
    }
    return { ok: true, out: '' };
  };
  return { exec, calls };
}

/**
 * @param {ReturnType<typeof phone>} device
 * @param {Record<string, string>} [files]
 */
const report = (device, files = { 'home.yaml': flow('home') }, platform = 'android') =>
  runFlows({
    platform,
    appId: APP,
    exec: device.exec,
    files: new Map(Object.entries(files)),
    settle: 0,
  });

describe('readFlow', () => {
  it('reads the screens and the smoke tag, in each way YAML writes them', () => {
    const { screens, smoke, problems } = readFlow(flow('home, settings'));
    assert.deepEqual(
      { screens, smoke, problems },
      { screens: ['home', 'settings'], smoke: true, problems: [] },
    );
    assert.equal(readFlow('tags: [slow, "smoke"]\n---\n').smoke, true);
    assert.equal(readFlow('tags: smoke\n---\n').smoke, true);
    assert.equal(readFlow('tags:\r\n  - smoke\r\n---\r\n').smoke, true);
  });

  it('takes no tag from another word, another key or the steps', () => {
    for (const text of [
      'tags:\n  - smoked\n---\n',
      'name: smoke\n---\n',
      'env:\n  - smoke\n---\n',
      'appId: x\n---\ntags:\n  - smoke\n',
    ])
      assert.equal(readFlow(text).smoke, false, text);
  });

  it('counts a screen only when a step of its own looks for that id', () => {
    /** @param {string} steps */
    const problems = (steps) => readFlow(`# screens: home\ntags: [smoke]\n---\n${steps}`).problems;
    for (const steps of [
      '- assertVisible:\n    id: home\n',
      "- assertVisible:\n    enabled: true\n    id: 'home'\n",
      '- extendedWaitUntil:\n    visible:\n      id: "home"\n    timeout: 9\n',
      '- assertVisible:\n    id: home # the first screen\n',
      '- extendedWaitUntil:\n    timeout: 9\n    visible:\n      id: home\n',
    ])
      assert.deepEqual(problems(steps), [], steps);
    for (const steps of [
      '- launchApp\n',
      '- assertVisible: home\n',
      '- assertNotVisible:\n    id: home\n',
      '- extendedWaitUntil:\n    notVisible:\n      id: home\n',
      '- tapOn:\n    id: home\n',
      '- assertVisible:\n    id: homepage\n',
      '- assertVisible:\n    text: x\n- tapOn:\n    id: home\n',
      '- runFlow:\n    when:\n      visible: x\n    commands:\n      - assertVisible:\n          id: home\n',
      '# - assertVisible:\n#    id: home\n',
      '- extendedWaitUntil:\n    visible:\n      text: Hi\n    notVisible:\n      id: home\n',
      '- assertVisible:\n    text: Hi\n    label: |\n      id: home\n',
      '- extendedWaitUntil:\n    visible:\n      text: Hi\n    label: |\n      id: home\n',
    ])
      assert.match(problems(steps).join(), /no step looks for it: write/, steps);
    for (const optional of [
      'optional: true',
      '"optional": true',
      'optional : true',
      'optional: # note\n      true',
      'optional: yes',
    ])
      assert.deepEqual(
        problems(`- assertVisible:\n    id: home\n    ${optional}\n`),
        ['a step is optional'],
        optional,
      );
    assert.deepEqual(problems('- assertVisible:\n    id: home\n    optional: false\n'), []);
    assert.match(
      problems('- launchApp\n---\n- assertVisible:\n    id: home\n').join(),
      /no step looks for it.*after a second "---" never run/,
    );
  });

  it("finds nothing wrong with the template's own flow", () => {
    const home = readFileSync(join(TEMPLATES_DIR, 'mobile/apps/mobile/.maestro/home.yaml'), 'utf8');
    assert.deepEqual(readFlow(home), { screens: ['home'], smoke: true, problems: [] });
  });
});

describe('readLog', () => {
  it("finds the app's lines inside each platform's log format", () => {
    const ios = `2026-12-30 10:00:00.123 Df CiCheck[42:99] [com.facebook.react.log:javascript] ${started}\n`;
    assert.deepEqual(readLog(`${ios}x factory:error {"type":"TypeError"}\n`), {
      shas: [SHA],
      errors: 1,
    });
  });

  it('takes no commit that is not a whole one', () => {
    assert.deepEqual(readLog('factory:app {"sha":"abc"}\nfactory:app {}').shas, []);
  });
});

describe('runFlows', () => {
  for (const platform of ['android', 'ios']) {
    it(`reports each flow with its own errors (${platform})`, async () => {
      const device = phone({
        log: (name) =>
          name === 'play' ? `${started}\nfactory:error {"type":"TypeError"}\n` : started,
      });
      const files = {
        'play.yaml': flow('player, queue'),
        'home.yaml': flow('home'),
        'slow.yaml': '---\n',
      };
      const { report: r, problems } = await report(device, files, platform);
      assert.deepEqual(problems, []);
      assert.deepEqual(r, {
        platform,
        sha: SHA,
        flows: [
          { platform, name: 'home', ok: true, screens: ['home'], errors: 0 },
          { platform, name: 'play', ok: true, screens: ['player', 'queue'], errors: 1 },
        ],
      });
      assert.equal(device.calls.filter((c) => c.startsWith('maestro')).length, 2);
    });
  }

  /** @type {[string, Parameters<typeof phone>[0], RegExp, Record<string, string>?][]} */
  const cases = [
    ['a flow fails', { fails: ['home'] }, /^home: the flow failed$/],
    [
      'the app crashes at start',
      { fails: ['home'], gone: true, log: '' },
      /the app reported no commit/,
    ],
    ['the app is gone at the end', { gone: true }, /^home: the app was not running at the end$/],
    [
      'the app reports no commit',
      { log: '' },
      /^home: the app reported no commit \(0 lines of its log read\)$/,
    ],
    ["the log can't be read", { broken: ['logcat -d'] }, /log couldn't be read/],
    ["the log can't be cleared", { broken: ['main,crash -c'] }, /log couldn't be cleared/],
    [
      'a flow names no screens',
      {},
      /must name its screens/,
      { 'home.yaml': 'tags: [smoke]\n---\n' },
    ],
    [
      'no flow is tagged smoke',
      {},
      /no flow with the tag smoke/,
      { 'home.yaml': '# screens: home\n---\n' },
    ],
    ['there are no flows', {}, /no flow with the tag smoke/, {}],
  ];
  for (const [name, options, problem, files] of cases) {
    it(`has a problem when ${name}`, async () => {
      const { report: r, problems } = await report(phone(options), files);
      assert.ok(
        problems.some((p) => problem.test(p)),
        problems.join('\n'),
      );
      assert.ok(r.flows.every((f) => !f.ok));
    });
  }

  it("hides Android's own error dialogs first, and says what was on the screen after a failure", async () => {
    const device = phone({ fails: ['home'] });
    /** @type {string[]} */
    const notes = [];
    const files = new Map([['home.yaml', flow('home')]]);
    const note = (/** @type {string} */ text) => void notes.push(text);
    await runFlows({ platform: 'android', appId: APP, exec: device.exec, files, note, settle: 0 });
    assert.equal(device.calls[0], 'adb shell settings put global hide_error_dialogs 1');
    assert.equal(
      notes.at(-1),
      'On the screen when home failed: mCurrentFocus=Window{1 u0 Not Responding} mFocusedApp=null',
    );
  });

  it('has a problem when a tag is misspelt, though another flow runs', async () => {
    const files = { 'home.yaml': flow('home'), 'play.yaml': 'tags: [smoke.off]\n---\n' };
    const { problems } = await report(phone({}), files);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^play\.yaml: its tags can't be read, or mention smoke/);
  });

  it("asks iOS for the app's own log lines, which it leaves out by default", async () => {
    const device = phone({ broken: ['log config'] });
    assert.deepEqual((await report(device, undefined, 'ios')).problems, []);
    const shows = device.calls.filter((line) => line.includes('log show'));
    assert.equal(shows.length, 2);
    for (const line of shows) assert.match(line, /log show --info /);
  });

  for (const [what, platform, options, expected] of /** @type {const} */ ([
    [
      "Android's crash log",
      'android',
      { crash: `FATAL EXCEPTION: main\nProcess: ${APP}, PID: 42\n` },
      ['home: the app crashed'],
    ],
    [
      'what React Native died of on iOS',
      'ios',
      { crash: 'x F  Player[4:9] [com.facebook.react.log:native] Unhandled JS Exception: x\n' },
      ['home: the app crashed'],
    ],
    [
      'a crash report on iOS',
      'ios',
      { reports: '/Users/runner/Library/Logs/DiagnosticReports/Player-1.ips\n' },
      ['home: the app crashed'],
    ],
    ["no crash in another app's", 'android', { crash: `Process: ${APP}.beta, PID: 7\n` }, []],
    [
      "no answer in an Android log it can't read",
      'android',
      { broken: ['-b crash -d'] },
      ["home: the device's crash reports couldn't be read"],
    ],
    [
      "no answer in an iOS log it can't read",
      'ios',
      { broken: ['Unhandled JS Exception'] },
      ["home: the device's crash reports couldn't be read"],
    ],
    [
      "no answer in iOS reports it can't read",
      'ios',
      { broken: ['find '] },
      ["home: the device's crash reports couldn't be read"],
    ],
  ])) {
    it(`sees ${what}`, async () => {
      const device = phone({
        ...options,
        broken: [...('broken' in options ? options.broken : [])],
      });
      assert.deepEqual((await report(device, undefined, platform)).problems, expected);
    });
  }

  it('has a problem when flows ran on different builds, and names no commit', async () => {
    const device = phone({
      log: (name) => (name === 'home' ? started : started.replace(SHA, OTHER)),
    });
    const { report: r, problems } = await report(device, {
      'home.yaml': flow('a'),
      'b.yaml': flow('b'),
    });
    assert.match(problems.join('\n'), /more than one commit/);
    assert.equal(r.sha, '');
  });
});

describe('the command', () => {
  /**
   * @param {ReturnType<typeof phone>} device
   * @param {Record<string, string>} files
   * @param {string[]} [args]
   */
  async function command(device, files, args = ['android', APP]) {
    const folder = mkdtempSync(join(tmpdir(), 'factory-flows-'));
    /** @type {string[]} */
    const lines = [];
    try {
      for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);
      const log = (/** @type {string} */ line) => lines.push(line);
      const code = await main(args, { exec: device.exec, folder, log, settle: 0 });
      return { code, lines, previews: lines.filter((l) => l.startsWith('factory:preview ')) };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  it('prints one line and passes when all is well', async () => {
    const { code, previews } = await command(phone(), { 'home.yaml': flow('home') });
    assert.equal(code, 0);
    assert.equal(previews.length, 1);
    assert.equal(JSON.parse(previews[0].slice('factory:preview '.length)).sha, SHA);
  });

  for (const [name, device, files] of /** @type {const} */ ([
    ['a flow fails', phone({ fails: ['home'] }), { 'home.yaml': flow('home') }],
    ['the app reports no commit', phone({ log: '' }), { 'home.yaml': flow('home') }],
    ['there are no flows', phone(), {}],
  ])) {
    it(`prints the line and fails when ${name}`, async () => {
      const { code, lines, previews } = await command(device, files);
      assert.equal(code, 1);
      assert.equal(previews.length, 1);
      assert.ok(lines.some((l) => l.startsWith('preview: ')));
    });
  }

  it('says which flows it leaves out, and refuses one in a subfolder', async () => {
    const files = { 'home.yaml': flow('home'), 'slow.yaml': 'appId: x\n---\n' };
    assert.match(
      (await command(phone(), files)).lines.join('\n'),
      /slow\.yaml is not tagged smoke/,
    );
    const folder = mkdtempSync(join(tmpdir(), 'factory-flows-'));
    try {
      mkdirSync(join(folder, 'player'));
      writeFileSync(join(folder, 'player', 'play.yaml'), flow('player'));
      assert.throws(() => readFlows(folder), /directly in .*player\/play\.yaml/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('refuses a platform it does not know', async () => {
    assert.equal((await command(phone(), {}, ['web', APP])).code, 2);
  });

  it("takes a program's exit status, and one that isn't there, as they are", () => {
    assert.deepEqual(run(process.execPath, ['-e', 'console.log(1)']), { ok: true, out: '1\n' });
    assert.equal(run(process.execPath, ['-e', 'process.exit(3)']).ok, false);
    assert.equal(run('factory-no-such-program', []).ok, false);
  });

  it('runs from the command line', () => {
    const script = join(TEMPLATES_DIR, 'mobile/apps/mobile/scripts/preview-report.mjs');
    const r = spawnSync(process.execPath, [script, 'web', APP], { encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stdout, /^Usage: /);
  });
});

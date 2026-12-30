// @ts-check
// Cycle 3, R2.2: the mobile template's preview-report.mjs, with a stand-in for the device and Maestro.
import assert from 'node:assert/strict';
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
 *   gone?: boolean, broken?: string[], crash?: string }} options  `broken`: commands that fail, such as 'logcat -d'
 */
function phone({ log = started, fails = [], gone = false, broken = [], crash = '' } = {}) {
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
    if (line.includes('-b crash -d')) return { ok: true, out: crash };
    if (line.includes('Unhandled JS Exception') || command === 'find') {
      return { ok: true, out: crash };
    }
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
    ])
      assert.match(problems(steps).join(), /no assertVisible step looks for that id/, steps);
    assert.match(
      problems('- assertVisible:\n    id: home\n    optional: true\n').join(),
      /optional/,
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

  it("asks iOS for the app's own log lines, which it leaves out by default", async () => {
    const device = phone({ broken: ['log config'] });
    assert.deepEqual((await report(device, undefined, 'ios')).problems, []);
    const shows = device.calls.filter((line) => line.includes('log show'));
    assert.equal(shows.length, 2);
    for (const line of shows) assert.match(line, /log show --info /);
  });

  for (const [what, crash] of [
    [
      'what React Native died of',
      'x F  CiCheck[4:9] [com.facebook.react.log:native] Unhandled JS Exception\n',
    ],
    ['a crash report', '/Users/runner/Library/Logs/DiagnosticReports/CiCheck-1.ips\n'],
  ]) {
    it(`sees a crash on iOS from ${what}`, async () => {
      const { problems } = await report(phone({ crash }), undefined, 'ios');
      assert.deepEqual(problems, ['home: the app crashed']);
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
});

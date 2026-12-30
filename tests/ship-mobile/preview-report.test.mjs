// @ts-check
// Cycle 3, R2.2: the mobile template's preview-report.mjs, with a stand-in for the device and Maestro.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';
import {
  flowHeader,
  readLog,
  runFlows,
} from '../../plugins/factory/templates/mobile/apps/mobile/scripts/preview-report.mjs';

const APP = 'com.example.player';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const OTHER = 'f'.repeat(40);
const started = `factory:app {"sha":"${SHA}"}`;
/** @param {string} screens */
const flow = (screens) => `# screens: ${screens}\nappId: x\ntags:\n  - smoke\n---\n- launchApp\n`;

/**
 * A device whose app logs `log` during each flow.
 * @param {{ platform?: string, log?: string | ((flow: string) => string), fails?: string[],
 *   gone?: boolean, broken?: string[] }} options  `broken`: commands that fail, such as 'logcat -d'
 */
function phone({ log = started, fails = [], gone = false, broken = [] } = {}) {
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

describe('flowHeader', () => {
  it('reads the screens and the smoke tag, in both ways YAML writes a list', () => {
    assert.deepEqual(flowHeader(flow('home, settings')), {
      screens: ['home', 'settings'],
      smoke: true,
    });
    assert.equal(flowHeader('# screens: a\ntags: [slow, "smoke"]\n---\n').smoke, true);
    assert.equal(flowHeader('# screens: a\r\ntags:\r\n  - smoke\r\n---\r\n').smoke, true);
  });

  it('takes no tag from another word, another key or the steps', () => {
    for (const text of [
      'tags:\n  - smoked\n---\n',
      'name: smoke\n---\n',
      'env:\n  - smoke\n---\n',
      'appId: x\n---\ntags:\n  - smoke\n',
    ])
      assert.equal(flowHeader(text).smoke, false, text);
  });

  it("reads the template's own flow", () => {
    const home = readFileSync(join(TEMPLATES_DIR, 'mobile/apps/mobile/.maestro/home.yaml'), 'utf8');
    assert.deepEqual(flowHeader(home), { screens: ['home'], smoke: true });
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
    ['the app reports no commit', { log: '' }, /^home: the app reported no commit$/],
    ["the log can't be read", { broken: ['logcat -d'] }, /log couldn't be read/],
    ["the log can't be cleared", { broken: ['logcat -c'] }, /log couldn't be cleared/],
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

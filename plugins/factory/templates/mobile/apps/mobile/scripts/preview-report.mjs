#!/usr/bin/env node
// @ts-check
// Runs the app's smoke flows on the device that .github/workflows/mobile-preview.yml started, and
// prints one line that says what happened, which the factory's Verify reads from the job's log:
//
//   factory:preview {"platform":"android","sha":"…","flows":[{"platform":"android","name":"home",
//                    "ok":true,"screens":["home"],"errors":0}]}
//
// `sha` is the commit the app itself reported (src/factory/report.ts), never the workflow's. Flows
// run one at a time, so that each one's errors are its own. It fails when a flow failed, when the
// app didn't start or was gone at the end, and when there is no flow or no single commit.
//
// The factory's own file: a pull request can't change it, because Verify rests on it.
//
// Usage: node scripts/preview-report.mjs <android|ios> <app id>
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const FLOWS = '.maestro';
const FLOW_MINUTES = 10;

/**
 * @typedef {object} Flow
 * @property {string} platform
 * @property {string} name
 * @property {boolean} ok
 * @property {string[]} screens
 * @property {number} errors
 */
/**
 * @typedef {object} Report
 * @property {string} platform
 * @property {string} sha
 * @property {Flow[]} flows
 */
/**
 * @typedef {object} RunOptions
 * @property {string} platform
 * @property {string} appId
 * @property {Exec} exec
 * @property {Map<string, string>} files   each flow file's name and text
 * @property {(line: string) => void} [note]
 * @property {number} [settle]             milliseconds to wait for the log after a flow
 */
/**
 * @typedef {object} Outcome
 * @property {Report} report
 * @property {string[]} problems
 */
/** @typedef {(command: string, args: string[], show?: boolean) => { ok: boolean, out: string }} Exec */

/**
 * A flow file's screens and whether it's a smoke flow, from the part before its `---`.
 * @param {string} text
 */
export function flowHeader(text) {
  const [head] = text.replace(/\r\n/g, '\n').split(/^---\s*$/m);
  const screens = /^# screens:(.*)/.exec(head)?.[1] ?? '';
  const tags = /^tags:[ \t]*(\[.*\]|(?:\n[ \t]*-.*)*)/m.exec(head)?.[1] ?? '';
  return {
    screens: screens
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    smoke: tags.split(/[\s,[\]'"-]+/).includes('smoke'),
  };
}

/**
 * What the app logged: the commits it reported and how many uncaught errors.
 * @param {string} log
 */
export function readLog(log) {
  const shas = [...log.matchAll(/factory:app \{"sha":"([0-9a-f]{40})"\}/g)].map((m) => m[1]);
  return { shas, errors: [...log.matchAll(/factory:error \{"type":"\w+"\}/g)].length };
}

/**
 * How to read the app's log and see that it runs, on each platform.
 * @param {string} platform
 * @param {string} appId
 * @param {Exec} exec
 */
export function device(platform, appId, exec) {
  if (platform === 'android') {
    return {
      clear: () => exec('adb', ['logcat', '-c']),
      log: () => exec('adb', ['logcat', '-d', '-v', 'raw', '-s', 'ReactNativeJS:V']),
      running: () => exec('adb', ['shell', 'pidof', appId]).out.trim() !== '',
    };
  }
  let since = 0;
  const inSimulator = (/** @type {string[]} */ ...args) =>
    exec('xcrun', ['simctl', 'spawn', 'booted', ...args]);
  return {
    clear: () => {
      since = Math.floor(Date.now() / 1000);
      return { ok: true, out: '' };
    },
    log: () =>
      inSimulator(
        'log',
        'show',
        '--style',
        'compact',
        '--start',
        `@${since}`,
        '--predicate',
        'subsystem == "com.facebook.react.log"',
      ),
    running: () =>
      inSimulator('launchctl', 'list')
        .out.split('\n')
        .some((line) => /^\d+\s/.test(line) && line.includes(`UIKitApplication:${appId}[`)),
  };
}

/**
 * Runs every smoke flow and says what happened.
 * @param {RunOptions} options
 * @returns {Promise<Outcome>}
 */
export async function runFlows({ platform, appId, exec, files, note = () => {}, settle = 3000 }) {
  /** @type {Flow[]} */
  const flows = [];
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const shas = new Set();
  const app = device(platform, appId, exec);
  for (const [file, text] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const { screens, smoke } = flowHeader(text);
    if (!smoke) continue;
    const name = file.replace(/\.ya?ml$/, '');
    note(`Flow ${name}`);
    /** @type {string[]} */
    const wrong = [];
    if (!screens.length) wrong.push('its first line must name its screens, as "# screens: home"');
    if (!app.clear().ok) wrong.push("the device's log couldn't be cleared");
    const ran = exec(
      'maestro',
      [`--platform=${platform}`, 'test', `--test-output-dir=preview/${name}`, `${FLOWS}/${file}`],
      true,
    );
    if (!ran.ok) wrong.push('the flow failed');
    // The log is written a moment after the app does.
    await sleep(settle);
    if (!app.running()) wrong.push('the app was not running at the end');
    const log = app.log();
    if (!log.ok) wrong.push("the app's log couldn't be read");
    const said = readLog(log.out);
    if (!said.shas.length) wrong.push('the app reported no commit');
    for (const sha of said.shas) shas.add(sha);
    flows.push({ platform, name, ok: !wrong.length, screens, errors: said.errors });
    problems.push(...wrong.map((w) => `${name}: ${w}`));
  }
  if (!flows.length) problems.push('there is no flow with the tag smoke');
  if (shas.size > 1) problems.push('the app reported more than one commit');
  const sha = shas.size === 1 ? [...shas][0] : '';
  return { report: { platform, sha, flows }, problems };
}

/** @type {Exec} */
function run(command, args, show = false) {
  const r = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', show ? 'inherit' : 'pipe', 'inherit'],
    timeout: FLOW_MINUTES * 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) console.error(`${command}: ${r.error.message}`);
  return { ok: r.status === 0, out: r.stdout ?? '' };
}

async function main() {
  const [platform, appId] = process.argv.slice(2);
  if (!['android', 'ios'].includes(platform) || !appId) {
    console.error('Usage: node scripts/preview-report.mjs <android|ios> <app id>');
    process.exit(2);
  }
  const files = new Map(
    readdirSync(FLOWS)
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => [f, readFileSync(join(FLOWS, f), 'utf8')]),
  );
  const { report, problems } = await runFlows({
    platform,
    appId,
    exec: run,
    files,
    note: console.log,
  });
  console.log(`factory:preview ${JSON.stringify(report)}`);
  for (const problem of problems) console.error(`preview: ${problem}`);
  process.exit(problems.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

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
// app didn't start, crashed (even if the flow opened it again) or was gone at the end, when a flow
// names a screen it doesn't check, and when there is no flow or no single commit.
//
// It runs on a machine that never ran the product's own code (mobile-preview.yml), so it uses
// nothing but Node.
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
/**
 * @typedef {object} MainOptions
 * @property {Exec} [exec]
 * @property {string} [folder]
 * @property {(line: string) => void} [log]
 * @property {number} [settle]
 */
/** @typedef {(command: string, args: string[], show?: boolean) => { ok: boolean, out: string }} Exec */

/**
 * The ids that a flow's own steps look for, in the two ways a flow may write that. Lines are read by
 * their exact indent, so that a line of another step, or of a longer text, never counts.
 * @param {string} steps
 */
function idsSeen(steps) {
  /** @type {string[]} */
  const seen = [];
  let step = '';
  let visible = false;
  for (const line of steps.split('\n')) {
    if (/^\S/.test(line)) {
      step = /^- (assertVisible|extendedWaitUntil):\s*$/.exec(line)?.[1] ?? '';
      visible = false;
    } else if (/^ {1,4}\S/.test(line)) visible = /^ {4}visible:\s*$/.test(line);
    const indent = step === 'assertVisible' ? 4 : step && visible ? 6 : 0;
    const id = /^( +)id: *(.*?)(?:\s+#.*)?\s*$/.exec(line);
    if (id && id[1].length === indent) seen.push(id[2].replace(/^(['"])(.*)\1$/, '$2'));
  }
  return seen;
}

/**
 * Whether a flow has the tag smoke, and whether it seems meant to but doesn't: such a flow would go
 * unrun without anyone noticing. The factory's constraint check reads the tag the same way.
 * @param {string} text
 */
export function readTags(text) {
  const [head] = text.replace(/\r\n/g, '\n').split(/^(?:---|\.\.\.).*$/m);
  const lines = head
    .split('\n')
    .map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd())
    .filter(Boolean);
  const at = lines.findIndex((l) => /^(['"]?)tags\1\s*:/.test(l));
  if (at < 0) return { smoke: false, unsure: false };
  const first = lines[at].replace(/^[^:]*:\s*/, '');
  // A [list] over several lines: the constraint check couldn't see a line taken out of it.
  if (first.startsWith('[') && !first.endsWith(']')) return { smoke: false, unsure: true };
  const after = lines.slice(at + 1);
  const end = after.findIndex((l) => !/^[\s\]-]/.test(l));
  const rest = end < 0 ? after : after.slice(0, end);
  const names = first
    ? [first, ...rest]
        .join(' ')
        .replace(/^\[|\]\s*$/g, '')
        .split(',')
    : rest.map((l) => /^\s*-\s+(.*)$/.exec(l)?.[1] ?? '');
  const smoke = names.some((n) => /^(['"]?)smoke\1$/.test(n.trim()));
  return { smoke, unsure: !smoke && /smoke/i.test([first, ...rest].join(' ')) };
}

/**
 * What a flow file says it does, from the part before its `---`, and what is wrong with it. A screen
 * counts only if a step of the flow itself looks for it, by its testID, and can't be skipped.
 * @param {string} text
 */
export function readFlow(text) {
  const [head, steps = '', ...more] = text.replace(/\r\n/g, '\n').split(/^(?:---|\.\.\.).*$/m);
  const screens = (/^# screens:(.*)/.exec(head)?.[1] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = idsSeen(steps);
  /** @type {string[]} */
  const problems = [];
  if (!screens.length) problems.push('its first line must name its screens, as "# screens: home"');
  for (const screen of screens.filter((s) => !seen.includes(s)))
    problems.push(
      `it names the screen "${screen}" but no step looks for it: write "- assertVisible:" and, indented by 4 on the next line, "id: ${screen}"`,
    );
  if (more.length) problems.push('steps after a second "---" never run');
  if (/\boptional\b['"]?\s*:(?![ \t]*false[ \t]*$)/im.test(steps))
    problems.push('a step is optional');
  return { screens, smoke: readTags(text).smoke, problems };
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
 * How to read the app's log, see that it runs and see that it crashed, on each platform.
 * @param {string} platform
 * @param {string} appId
 * @param {Exec} exec
 */
export function device(platform, appId, exec) {
  if (platform === 'android') {
    const crashedApp = new RegExp(`${appId.replaceAll('.', '\\.')}(?![\\w.])`);
    return {
      // A slow emulator's own apps stop responding, and Android says so in a dialog over this one.
      // An app that crashes or hangs is still found: by its log, and by the flow.
      prepare: () =>
        void exec('adb', ['shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1']),
      // Names of windows and packages only.
      front: () =>
        exec('adb', ['shell', 'dumpsys window | grep -E "mCurrentFocus|mFocusedApp"'])
          .out.trim()
          .replace(/\s+/g, ' '),
      clear: () => exec('adb', ['logcat', '-b', 'main,crash', '-c']),
      log: () => exec('adb', ['logcat', '-d', '-v', 'raw', '-s', 'ReactNativeJS:V']),
      running: () => exec('adb', ['shell', 'pidof', appId]).out.trim() !== '',
      // Holds the crashes of Java and native code alike, each with the process's name.
      crashes: () => {
        const { ok, out } = exec('adb', ['logcat', '-b', 'crash', '-d', '-v', 'raw']);
        return { ok, crashed: crashedApp.test(out) };
      },
    };
  }
  let since = 0;
  const inSimulator = (/** @type {string[]} */ ...args) =>
    exec('xcrun', ['simctl', 'spawn', 'booted', ...args]);
  const reactLog = 'subsystem == "com.facebook.react.log" AND category ==';
  // What the app logs is "info", which `log show` leaves out unless it's asked for.
  const show = (/** @type {string} */ predicate) => {
    const args = ['--info', '--style', 'compact', '--start', `@${since}`, '--predicate', predicate];
    return inSimulator('log', 'show', ...args);
  };
  return {
    prepare: () => {},
    front: () => '',
    clear: () => {
      since = Math.floor(Date.now() / 1000);
      // "info" is otherwise kept only in memory, and on a slow machine may be gone by the end. If
      // this doesn't work, a missing commit shows it.
      const mode = ['--mode', 'level:info,persist:info', '--subsystem', 'com.facebook.react.log'];
      inSimulator('log', 'config', ...mode);
      return { ok: true, out: '' };
    },
    log: () => show(`${reactLog} "javascript"`),
    running: () =>
      inSimulator('launchctl', 'list')
        .out.split('\n')
        .some((line) => /^\d+\s/.test(line) && line.includes(`UIKitApplication:${appId}[`)),
    // React Native logs what it dies of, and macOS writes a report for each crash in a simulator
    // that names the app. The report's age is in whole minutes, so a crash can count against the
    // next flow too.
    crashes: () => {
      const fatal = show(
        `${reactLog} "native" AND eventMessage BEGINSWITH "Unhandled JS Exception"`,
      );
      const minutes = Math.ceil((Date.now() / 1000 - since) / 60) + 1;
      const folder = `${process.env.HOME}/Library/Logs/DiagnosticReports`;
      // It isn't there until something has crashed.
      const there = exec('mkdir', ['-p', folder]);
      const reports = exec('find', [
        ...[folder, '-name', '*.ips', '-mmin', `-${minutes}`],
        ...['-exec', 'grep', '-q', `"bundleID":"${appId}"`, '{}', ';', '-print'],
      ]);
      const died = fatal.out.includes('[com.facebook.react.log:native]');
      return {
        ok: fatal.ok && there.ok && reports.ok,
        crashed: died || reports.out.trim() !== '',
      };
    },
  };
}

/**
 * Runs every smoke flow and says what happened.
 * @param {RunOptions} options
 * @returns {Promise<Outcome>}
 */
export async function runFlows({ platform, appId, exec, files, note = () => {}, settle = 5000 }) {
  /** @type {Flow[]} */
  const flows = [];
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const shas = new Set();
  const app = device(platform, appId, exec);
  app.prepare();
  for (const [file, text] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const { screens, smoke, problems: wrong } = readFlow(text);
    if (!smoke) {
      if (readTags(text).unsure)
        problems.push(
          `${file}: its tags can't be read, or mention smoke but not as the tag: write "tags:" and below it "  - smoke"`,
        );
      note(`Flow ${file} is not tagged smoke, so it doesn't run here`);
      continue;
    }
    const name = file.replace(/\.ya?ml$/, '');
    note(`Flow ${name}`);
    if (!app.clear().ok) wrong.push("the device's log couldn't be cleared");
    const ran = exec(
      'maestro',
      [`--platform=${platform}`, 'test', `--test-output-dir=preview/${name}`, `${FLOWS}/${file}`],
      true,
    );
    if (!ran.ok) {
      wrong.push('the flow failed');
      const front = app.front();
      if (front) note(`On the screen when ${name} failed: ${front}`);
    }
    // The log and a crash report are written a moment after the app does something.
    await sleep(settle);
    if (!app.running()) wrong.push('the app was not running at the end');
    const log = app.log();
    if (!log.ok) wrong.push("the app's log couldn't be read");
    const said = readLog(log.out);
    if (!said.shas.length) {
      const lines = log.out.split('\n').filter(Boolean).length;
      wrong.push(`the app reported no commit (${lines} lines of its log read)`);
    }
    for (const sha of said.shas) shas.add(sha);
    // Last, because macOS takes some seconds to write a crash report.
    const { ok, crashed } = app.crashes();
    if (!ok) wrong.push("the device's crash reports couldn't be read");
    if (crashed) wrong.push('the app crashed');
    flows.push({ platform, name, ok: !wrong.length, screens, errors: said.errors });
    problems.push(...wrong.map((w) => `${name}: ${w}`));
  }
  if (!flows.length) problems.push('there is no flow with the tag smoke');
  if (shas.size > 1) problems.push('the app reported more than one commit');
  const sha = shas.size === 1 ? [...shas][0] : '';
  return { report: { platform, sha, flows }, problems };
}

/** @type {Exec} */
export function run(command, args, show = false) {
  const r = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', show ? 'inherit' : 'pipe', 'inherit'],
    timeout: FLOW_MINUTES * 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) console.error(`${command}: ${r.error.message}`);
  return { ok: r.status === 0, out: r.stdout ?? '' };
}

/**
 * The flow files in a folder. One in a subfolder is an error: it would never run.
 * @param {string} folder
 */
export function readFlows(folder) {
  const found = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => /\.ya?ml$/.test(f));
  const nested = found.filter((f) => f.includes('/'));
  if (nested.length) throw new Error(`flows must be directly in ${folder}: ${nested.join(', ')}`);
  return new Map(found.map((f) => [f, readFileSync(join(folder, f), 'utf8')]));
}

/**
 * The whole command. Returns its exit code.
 * @param {string[]} args
 * @param {MainOptions} [options]
 */
export async function main(args, { exec = run, folder = FLOWS, log = console.log, settle } = {}) {
  const [platform, appId] = args;
  if (!['android', 'ios'].includes(platform) || !appId) {
    log('Usage: node scripts/preview-report.mjs <android|ios> <app id>');
    return 2;
  }
  const files = readFlows(folder);
  const { report, problems } = await runFlows({ platform, appId, exec, files, note: log, settle });
  log(`factory:preview ${JSON.stringify(report)}`);
  for (const problem of problems) log(`preview: ${problem}`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(await main(process.argv.slice(2)));

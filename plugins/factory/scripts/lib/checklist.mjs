// @ts-check
// The setup checklist (SPEC-bootstrap): one-time steps that modules list in
// skills/<module>/setup.json. This runs only each step's read-only `verify` command, never its
// `command`: those are printed for the owner (who: you) or run by Claude in a skill (who:
// claude). Verify output is never printed, because some of it names accounts; only ✅ / ❌.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { delimiter, extname, join } from 'node:path';
import { GitHubUnavailableError, ghStatus } from './gh.mjs';
import { PLUGIN_ROOT } from './plugin.mjs';
import { validate } from './schema.mjs';
import { renderText } from './templates.mjs';

/**
 * @typedef {object} Verify
 * @property {string[]} run
 * @property {string} [minVersion]
 * @property {string} [stdoutMatches]
 * @property {{ field: string, values: string[], where?: Record<string, unknown> }} [includes]
 * @property {Record<string, unknown>} [json]
 * @property {{ field: string, days: number }} [warnIfExpiresWithinDays]
 * @property {{ run: string[], stdoutMatches?: string, note: string }} [pendingIf]
 *   checked only when the rest fails: if it passes, the step is waiting, not undone
 */
/**
 * @typedef {object} Step
 * @property {string} id
 * @property {string} module
 * @property {'machine' | 'product'} scope
 * @property {string[]} [platforms]
 * @property {'you' | 'claude'} who
 * @property {string} do
 * @property {string} [command]
 * @property {string} [link]
 * @property {string} [browser] what to do with only a browser, in place of `do`
 * @property {string[]} [stores]
 * @property {boolean} [optional]
 * @property {Verify} [verify]
 */
/** @typedef {{ status: number | null, stdout: string, missing?: boolean }} ExecResult */
/** @typedef {(argv: string[]) => ExecResult} Exec */
/**
 * @typedef {object} Result
 * @property {Step} step
 * @property {'ok' | 'warn' | 'pending' | 'missing' | 'confirm'} state
 *   ok: verified · warn: verified, with a note · pending: nothing to do, it finishes by itself ·
 *   missing: needs doing · confirm: the owner must confirm it once
 * @property {string} [note]
 */

const SCHEMA = JSON.parse(
  readFileSync(join(PLUGIN_ROOT, 'schemas', 'setup-step.schema.json'), 'utf8'),
);
const SHELL_UNSAFE = /[&|<>^%"`$;()\r\n]/;

/**
 * All setup steps in the plugin (skills/<module>/setup.json), validated.
 * @param {string} [root]
 * @returns {Step[]}
 */
export function allSteps(root = PLUGIN_ROOT) {
  const skills = join(root, 'skills');
  /** @type {Step[]} */
  const steps = [];
  for (const dir of readdirSync(skills).sort()) {
    const file = join(skills, dir, 'setup.json');
    if (!existsSync(file)) continue;
    const list = JSON.parse(readFileSync(file, 'utf8'));
    const errors = validate(SCHEMA, list);
    if (errors.length) throw new Error(`skills/${dir}/setup.json: ${errors.join('; ')}`);
    steps.push(...list);
  }
  const ids = steps.map((s) => s.id);
  const dup = ids.find((id, k) => ids.indexOf(id) !== k);
  if (dup) throw new Error(`setup step id "${dup}" is used twice`);
  return steps;
}

/**
 * The steps for one scope and set of platforms, with `{{placeholders}}` filled.
 * @param {Step[]} steps
 * @param {{ scope: 'machine' | 'product', platforms?: string[], stores?: string[], values?: Record<string, string> }} filter
 * @returns {Step[]}
 */
export function selectSteps(steps, { scope, platforms, stores, values = {} }) {
  return steps
    .filter((s) => s.scope === scope)
    .filter((s) => !s.platforms || !platforms || s.platforms.some((p) => platforms.includes(p)))
    .filter((s) => !s.stores || !stores || s.stores.some((p) => stores.includes(p)))
    .map((s) => fill(s, values));
}

/**
 * @param {Step} step
 * @param {Record<string, string>} values
 * @returns {Step}
 */
function fill(step, values) {
  const at = `setup step ${step.id}`;
  /** @type {Step} */
  const out = { ...step, do: renderText(step.do, values, at) };
  if (step.command) out.command = renderText(step.command, values, at);
  if (step.link) out.link = renderText(step.link, values, at);
  if (step.browser) out.browser = renderText(step.browser, values, at);
  if (step.verify) {
    out.verify = { ...step.verify, run: step.verify.run.map((a) => renderText(a, values, at)) };
    const pending = step.verify.pendingIf;
    if (pending) {
      out.verify.pendingIf = {
        ...pending,
        run: pending.run.map((a) => renderText(a, values, at)),
        note: renderText(pending.note, values, at),
      };
    }
  }
  return out;
}

/**
 * Finds a program on PATH, with Windows' extensions.
 * @param {string} name
 * @param {NodeJS.ProcessEnv} env
 */
function which(name, env) {
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (env[pathKey] ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = join(dir, name + ext.toLowerCase());
      if (existsSync(file)) return file;
    }
  }
  // Installers that don't always reach PATH (a shell started before the install, an app's shell).
  const home = env.USERPROFILE || env.HOME || '';
  const known = /** @type {Record<string, string[]>} */ ({
    gh: [join(env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI', 'gh.exe')],
    claude: [join(home, '.local', 'bin', 'claude.exe'), join(home, '.local', 'bin', 'claude')],
  });
  return (known[name] ?? []).find((file) => home && existsSync(file)) ?? null;
}

/**
 * Runs a verify command without a shell (Windows .cmd shims, such as npm-installed CLIs, need
 * one; their arguments are checked for shell characters first).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Exec}
 */
export function defaultExec(env = process.env) {
  return (argv) => {
    const [name, ...args] = argv;
    const file = name === 'gh' && env.FACTORY_GH_BIN ? env.FACTORY_GH_BIN : which(name, env);
    if (!file) return { status: null, stdout: '', missing: true };
    if (name === 'gh') {
      try {
        const r = ghStatus(args, { env, timeout: 30_000 });
        return { status: r.status, stdout: `${r.stdout}\n${r.stderr}` };
      } catch (err) {
        if (!(err instanceof GitHubUnavailableError)) throw err;
        return { status: 1, stdout: err.message };
      }
    }
    /** @type {import('node:child_process').SpawnSyncOptionsWithStringEncoding} */
    // A shell sets `_` to the command it runs, and some tools find themselves through it: the
    // Railway IaC SDK runs `$_ --version`, and refuses to run when `_` is still the node that
    // started this script. So set it the same way.
    const options = {
      encoding: 'utf8',
      env: { ...env, _: file },
      timeout: 30_000,
      windowsHide: true,
    };
    const viaShell = ['.cmd', '.bat'].includes(extname(file).toLowerCase());
    if (viaShell && args.some((a) => SHELL_UNSAFE.test(a))) {
      return { status: null, stdout: '', missing: false };
    }
    const r = viaShell
      ? spawnSync([`"${file}"`, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' '), {
          ...options,
          shell: true,
        })
      : spawnSync(file, args, options);
    return { status: r.status, stdout: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
  };
}

/**
 * @param {string} text
 */
function firstVersion(text) {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/**
 * @param {number[]} have
 * @param {string} want
 */
function atLeast(have, want) {
  const need = want.split('.').map(Number);
  for (let k = 0; k < 3; k++) {
    const diff = (have[k] ?? 0) - (need[k] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

/**
 * Checks one step.
 * @param {Step} step
 * @param {{ exec: Exec, confirmed?: Record<string, string>, now?: Date }} ctx
 * @returns {Result}
 */
export function checkStep(step, { exec, confirmed = {}, now = new Date() }) {
  const v = step.verify;
  if (!v)
    return confirmed[step.id]
      ? { step, state: 'ok', note: 'confirmed' }
      : { step, state: 'confirm' };
  const result = verifyStep(step, v, exec, now);
  const p = v.pendingIf;
  if (result.state !== 'missing' || !p) return result;
  const r = exec(p.run);
  if (r.missing || r.status !== 0) return result;
  if (p.stdoutMatches && !new RegExp(p.stdoutMatches).test(r.stdout.trim())) return result;
  return { step, state: 'pending', note: p.note };
}

/**
 * Runs a step's verify command and judges its output.
 * @param {Step} step
 * @param {Verify} v
 * @param {Exec} exec
 * @param {Date} now
 * @returns {Result}
 */
function verifyStep(step, v, exec, now) {
  const r = exec(v.run);
  if (r.missing) return { step, state: 'missing', note: `${v.run[0]} isn't installed` };
  if (r.status !== 0) return { step, state: 'missing' };
  if (v.minVersion) {
    const have = firstVersion(r.stdout);
    if (!have || !atLeast(have, v.minVersion)) {
      return {
        step,
        state: 'missing',
        note: `${have ? have.join('.') : 'unknown version'}; needs ${v.minVersion}+`,
      };
    }
  }
  if (v.stdoutMatches && !new RegExp(v.stdoutMatches).test(r.stdout.trim()))
    return { step, state: 'missing' };
  /** @type {any} */
  let data;
  if (v.includes || v.json || v.warnIfExpiresWithinDays) {
    try {
      data = JSON.parse(r.stdout);
    } catch {
      return { step, state: 'missing', note: 'unexpected output' };
    }
  }
  if (v.includes) {
    const { field, values, where = {} } = v.includes;
    const entries = (Array.isArray(data) ? data : []).filter((x) =>
      Object.entries(where).every(([key, want]) => x?.[key] === want),
    );
    const have = new Set(entries.map((x) => x?.[field]));
    const lacking = values.filter((x) => !have.has(x));
    const scope = Object.entries(where)
      .map(([key, want]) => `${key} ${want}`)
      .join(', ');
    if (lacking.length) {
      return {
        step,
        state: 'missing',
        note: `missing ${lacking.join(', ')}${scope ? ` (${scope})` : ''}`,
      };
    }
  }
  if (v.json) {
    for (const [key, want] of Object.entries(v.json)) {
      if (data?.[key] !== want) return { step, state: 'missing' };
    }
  }
  if (v.warnIfExpiresWithinDays) {
    const at = Date.parse(String(data?.[v.warnIfExpiresWithinDays.field] ?? ''));
    const days = (at - now.getTime()) / 86_400_000;
    if (Number.isFinite(days) && days < v.warnIfExpiresWithinDays.days) {
      return { step, state: 'warn', note: `expires in ${Math.max(0, Math.floor(days))} days` };
    }
  }
  return { step, state: 'ok' };
}

const MARK = { ok: '✅', warn: '⚠️', pending: '⏳', missing: '❌', confirm: '❓' };

/**
 * The checklist as text: one line per step, and for each one not done, what to do.
 * @param {Result[]} results
 * @param {object} [options]
 * @param {string} [options.product]  owner/name, for the product steps' confirm command
 * @param {string} [options.pluginRoot]  the plugin's folder, so the confirm command runs as shown
 */
export function formatResults(results, { product, pluginRoot } = {}) {
  const script = pluginRoot ? `"${pluginRoot}/scripts/setup-check.mjs"` : 'setup-check.mjs';
  const lines = [];
  for (const { step, state, note } of results) {
    const optional = step.optional ? ' (optional)' : '';
    lines.push(`${MARK[state]} ${step.id}${optional}${note ? ` — ${note}` : ''}`);
    if (state === 'ok' || state === 'pending') continue;
    lines.push(`   ${step.who === 'claude' ? 'Claude: ' : ''}${step.do}`);
    if (step.command) lines.push(`   run: ${step.command}`);
    if (step.link) lines.push(`   see: ${step.link}`);
    if (state === 'confirm')
      lines.push(
        `   then confirm: node ${script} --confirm ${step.id}${
          step.scope === 'product' && product ? ` --product ${product}` : ''
        }`,
      );
  }
  return lines.join('\n');
}

/**
 * What to do for a step with only a browser. Nothing can be confirmed in a cloud session.
 * @param {Step} step
 */
export const browserText = (step) =>
  (step.browser ?? step.do).replace(" This can't be checked read-only, so confirm it once.", '');

/**
 * The steps for someone who has only a browser, with nothing checked: a cloud session has neither
 * the tools nor the sign-ins for that.
 * @param {Step[]} steps
 */
export function formatForBrowser(steps) {
  const lines = [];
  for (const step of steps) {
    lines.push(`▫️ ${step.id}${step.optional ? ' (optional)' : ''}`);
    lines.push(
      `   ${step.who === 'claude' && !step.browser ? 'Claude: ' : ''}${browserText(step)}`,
    );
    if (step.command && !step.browser && step.who === 'you')
      lines.push(`   on a computer, in a terminal: ${step.command}`);
    if (step.link) lines.push(`   see: ${step.link}`);
  }
  return lines.join('\n');
}

/**
 * Whether every required step is done (warnings, waiting steps and optional steps don't count
 * against it).
 * @param {Result[]} results
 */
export const allDone = (results) =>
  results.every(
    (r) => r.state === 'ok' || r.state === 'warn' || r.state === 'pending' || r.step.optional,
  );

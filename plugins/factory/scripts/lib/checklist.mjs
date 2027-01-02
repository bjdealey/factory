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
 * @property {string} [linkedProject] the Railway project that this folder must be linked with
 * @property {string} [minVersion]
 * @property {string} [stdoutMatches]
 * @property {{ field: string, values: string[], where?: Record<string, unknown> }} [includes]
 * @property {Record<string, unknown>} [json]
 * @property {{ field: string, days: number }} [warnIfExpiresWithinDays]
 * @property {{ run: string[], linkedProject?: string, stdoutMatches?: string, note: string }} [pendingIf]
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
 * @property {string} [see] what the owner sees when it has worked
 * @property {'release' | 'operate'} [for] what needs it
 * @property {string} [waitsFor] who else must act before it's done
 * @property {string[]} [needs] ids of the steps that come before it
 * @property {string} [gives] the field of the settings that it gives a value for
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
const RAILWAY_PROJECTS = 'https://railway.com/dashboard';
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
  checkNeeds(steps);
  return steps;
}

/**
 * Throws when a step could wait for ever: for a step that isn't in every list it is in itself, for
 * one that nobody has to do, or for itself.
 * @param {Step[]} steps
 */
function checkNeeds(steps) {
  const byId = new Map(steps.map((s) => [s.id, s]));
  /** @param {string[] | undefined} all @param {string[] | undefined} some */
  const covers = (all, some) => !all || (some?.every((x) => all.includes(x)) ?? false);
  for (const step of steps) {
    for (const id of step.needs ?? []) {
      const need = byId.get(id);
      const at = `setup step "${step.id}" needs "${id}"`;
      if (!need) throw new Error(`${at}, which no step has`);
      if (
        need.scope !== step.scope ||
        !covers(need.platforms, step.platforms) ||
        !covers(need.stores, step.stores)
      )
        throw new Error(`${at}, which isn't always in its list`);
      if (need.optional && !step.optional) throw new Error(`${at}, which is optional`);
    }
  }
  /** @type {Set<string>} */
  const clear = new Set();
  /** @param {string} id @param {string[]} path */
  const visit = (id, path) => {
    if (clear.has(id)) return;
    if (path.includes(id))
      throw new Error(
        `setup steps need each other: ${[...path.slice(path.indexOf(id)), id].join(' → ')}`,
      );
    for (const need of byId.get(id)?.needs ?? []) visit(need, [...path, id]);
    clear.add(id);
  };
  for (const step of steps) visit(step.id, []);
}

/**
 * The steps for one scope and set of platforms, with `{{placeholders}}` filled. Without the address
 * of the product's own project at Railway, its steps link to the list of projects. `branch` is the
 * one that has the product as it is now: the spec PR's before Gate 1, and otherwise develop.
 * @param {Step[]} steps
 * @param {{ scope: 'machine' | 'product', platforms?: string[], stores?: string[], values?: Record<string, string> }} filter
 * @returns {Step[]}
 */
export function selectSteps(steps, { scope, platforms, stores, values = {} }) {
  return steps
    .filter((s) => s.scope === scope)
    .filter((s) => !s.platforms || !platforms || s.platforms.some((p) => platforms.includes(p)))
    .filter((s) => !s.stores || !stores || s.stores.some((p) => stores.includes(p)))
    .map((s) => fill(s, { railwayProject: RAILWAY_PROJECTS, branch: 'develop', ...values }));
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
  if (step.see) out.see = renderText(step.see, values, at);
  if (step.verify) {
    out.verify = { ...step.verify, run: step.verify.run.map((a) => renderText(a, values, at)) };
    if (step.verify.linkedProject)
      out.verify.linkedProject = renderText(step.verify.linkedProject, values, at);
    const pending = step.verify.pendingIf;
    if (pending) {
      out.verify.pendingIf = {
        ...pending,
        run: pending.run.map((a) => renderText(a, values, at)),
        note: renderText(pending.note, values, at),
        ...(pending.linkedProject
          ? { linkedProject: renderText(pending.linkedProject, values, at) }
          : {}),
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
 * Why this folder isn't linked with the Railway project `name`, or ''. It never names the one that
 * it is linked with, which may be a client's.
 * @param {string} name
 * @param {Exec} exec
 */
function linkProblem(name, exec) {
  const r = exec(['railway', 'status', '--json']);
  if (r.missing) return "railway isn't installed";
  let linked;
  try {
    linked = r.status === 0 ? JSON.parse(r.stdout)?.name : undefined;
  } catch {
    // Not JSON: Railway said something else, so what it's linked with isn't known.
  }
  if (linked === name) return '';
  return typeof linked === 'string'
    ? `this folder is linked with another Railway project, not ${name}: run railway link and pick ${name}`
    : `this folder isn't linked with the Railway project ${name}: if it exists, run railway link and pick it`;
}

/**
 * The page of the product's project at Railway. Railway tells it only to its own CLI, for the
 * project that this folder is linked with, so only when that is the product's.
 * @param {string} name
 * @param {Exec} exec
 * @returns {string | undefined}
 */
export function railwayProject(name, exec) {
  if (linkProblem(name, exec)) return undefined;
  const r = exec(['railway', 'open', '--print']);
  if (r.status !== 0) return undefined;
  return /https:\/\/railway\.com\/project\/[\w-]+/.exec(r.stdout)?.[0];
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
  if (p.linkedProject && linkProblem(p.linkedProject, exec)) return result;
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
  const problem = v.linkedProject ? linkProblem(v.linkedProject, exec) : '';
  if (problem) return { step, state: 'missing', note: problem };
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

/**
 * The one step to do now: the first that isn't done and whose needs are. A step that finishes by
 * itself is nobody's to do, so it's passed over, and what needs it waits.
 * @param {Result[]} results
 * @returns {{ next: Result | null, note: string | null }} note: why there is none, while something
 *   isn't done yet
 */
export function nextStep(results) {
  const ids = (/** @type {Result[]} */ list) => list.map((r) => r.step.id);
  const done = new Set(ids(results.filter((r) => r.state === 'ok' || r.state === 'warn')));
  const pending = results.filter((r) => r.state === 'pending');
  const open = results.filter(
    (r) => !done.has(r.step.id) && r.state !== 'pending' && !r.step.optional,
  );
  const next = open.find((r) => (r.step.needs ?? []).every((id) => done.has(id)));
  if (next) return { next, note: null };
  if (open.length) {
    const holding = pending.filter((p) => open.some((r) => r.step.needs?.includes(p.step.id)));
    return {
      next: null,
      note: `There's nothing to do right now, but it isn't all done: ${ids(open).join(', ')} can only be done once ${ids(holding).join(', ')} has finished by itself. Run this again later.`,
    };
  }
  return {
    next: null,
    note: pending.length
      ? `There's nothing left to do: ${ids(pending).join(', ')} finishes by itself.`
      : null,
  };
}

const MARK = { ok: '✅', warn: '⚠️', pending: '⏳', missing: '❌', confirm: '❓' };

/**
 * @typedef {object} Shown
 * @property {string} [product]  owner/name, for the product steps' confirm command
 * @property {string} [pluginRoot]  the plugin's folder, so the confirm command runs as shown
 * @property {{ slug: string, platforms: string[] }} [record]  the cycle whose record is being written
 */

/**
 * The command that records a step as done, for one that only the owner can say is.
 * @param {Result} result
 * @param {Shown} [options]
 * @returns {string | null}
 */
export function confirmCommand({ step, state }, { product, pluginRoot, record } = {}) {
  if (state !== 'confirm') return null;
  const script = pluginRoot ? `"${pluginRoot}/scripts/setup-check.mjs"` : 'setup-check.mjs';
  if (record) return `${recordCommand(script, product, record)} --confirm ${step.id}`;
  const whose = step.scope === 'product' && product ? ` --product ${product}` : '';
  return `node ${script} --confirm ${step.id}${whose}`;
}

/** @param {string} script @param {string | undefined} product @param {NonNullable<Shown['record']>} record */
const recordCommand = (script, product, { slug, platforms }) =>
  `node ${script} --product ${product} --platforms ${platforms.join(',')} --record ${slug}`;

/**
 * The command that records that the owner did their part of a step and now waits for someone else,
 * for a step where that can be.
 * @param {Result} result
 * @param {Shown} options
 * @returns {string | null}
 */
export function waitingCommand({ step }, { product, pluginRoot, record }) {
  if (!record || !step.waitsFor) return null;
  const script = pluginRoot ? `"${pluginRoot}/scripts/setup-check.mjs"` : 'setup-check.mjs';
  return `${recordCommand(script, product, record)} --waiting ${step.id}`;
}

/**
 * The checklist as text: one line per step, and for each one not done, what to do.
 * @param {Result[]} results
 * @param {Shown} [options]
 */
export function formatResults(results, options = {}) {
  const lines = [];
  for (const result of results) {
    const { step, state, note } = result;
    const optional = step.optional ? ' (optional)' : '';
    lines.push(`${MARK[state]} ${step.id}${optional}${note ? ` — ${note}` : ''}`);
    if (state === 'ok' || state === 'pending') continue;
    lines.push(`   ${step.who === 'claude' ? 'Claude: ' : ''}${step.do}`);
    if (step.command) lines.push(`   run: ${step.command}`);
    if (step.link) lines.push(`   see: ${step.link}`);
    if (step.see) lines.push(`   when it's done: ${step.see}`);
    const confirm = confirmCommand(result, options);
    if (confirm) lines.push(`   then confirm: ${confirm}`);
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
    if (step.see) lines.push(`   when it's done: ${step.see}`);
  }
  return lines.join('\n');
}

/**
 * The next step as text, on its own.
 * @param {Result} result
 * @param {Shown & { browser?: boolean }} [options]  browser: for someone who has only a browser
 */
export function formatNext(result, { browser = false, ...shown } = {}) {
  const { step, note } = result;
  const claude = step.who === 'claude' && !(browser && step.browser);
  const lines = [
    `Next step${claude ? ', for Claude' : ''}: ${step.id}${note ? ` — ${note}` : ''}`,
    `   ${browser ? browserText(step) : step.do}`,
  ];
  if (step.command && !(browser && (step.browser || step.who === 'claude')))
    lines.push(`   ${browser ? 'on a computer, in a terminal' : 'run'}: ${step.command}`);
  if (step.link) lines.push(`   see: ${step.link}`);
  if (step.see) lines.push(`   when it's done: ${step.see}`);
  // In a cloud session only a cycle's record can take the owner's word.
  const confirm = browser && !shown.record ? null : confirmCommand(result, shown);
  if (confirm) lines.push(`   then confirm: ${confirm}`);
  const waiting = waitingCommand(result, shown);
  if (waiting) lines.push(`   or, while it waits for ${step.waitsFor}: ${waiting}`);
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

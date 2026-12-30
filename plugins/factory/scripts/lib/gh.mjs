// @ts-check
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { GitHubUnavailableError, restGh, usesRest } from './gh-rest.mjs';
import { publicGhText } from './public-text.mjs';

// In a cloud session, all of these answer from REST: see gh-rest.mjs.
export { GitHubUnavailableError, NotReadableHereError, UnsupportedGhError } from './gh-rest.mjs';

const TIMEOUT = 60_000;

/**
 * Runs a read-only `gh` command and parses its JSON output. `FACTORY_GH_BIN` replaces `gh`
 * (tests point it at a stub; a `.mjs` or `.js` path is run with Node).
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {any}
 */
export function ghJson(args, { cwd = process.cwd(), env = process.env } = {}) {
  const label = `gh ${args.slice(0, 2).join(' ')}`;
  let stdout;
  try {
    stdout = runGh(args, cwd, env);
  } catch (err) {
    if (err instanceof GitHubUnavailableError) throw err;
    throw new GitHubUnavailableError(`\`${label}\` failed: ${firstErrorLine(err)}`);
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new GitHubUnavailableError(`\`${label}\` didn't return JSON`);
  }
}

/**
 * Runs a read-only `gh` command only to learn whether it succeeds. Its output is never
 * returned: `gh auth status` prints account details. On failure, `detail` is the first line of
 * the error.
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {{ ok: boolean, detail: string }}
 */
export function ghSucceeds(args, { cwd = process.cwd(), env = process.env } = {}) {
  try {
    runGh(args, cwd, env);
    return { ok: true, detail: '' };
  } catch (err) {
    return { ok: false, detail: firstErrorLine(err) };
  }
}

/**
 * Runs a `gh` command that may change something (bootstrap's scripts), optionally with text on
 * stdin for `--input -`. Returns stdout; throws GitHubUnavailableError with gh's first error
 * line, which for an API call starts with the HTTP status (e.g. "HTTP 404"). An issue or PR
 * title, body or comment goes out with no Railway address in it (public-text.mjs).
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, input?: string }} [options]
 * @returns {string}
 */
export function ghRun(args, { cwd = process.cwd(), env = process.env, input } = {}) {
  const text = publicGhText(args, input);
  try {
    return runGh(text.args, cwd, env, text.input);
  } catch (err) {
    if (err instanceof GitHubUnavailableError) throw err;
    throw new GitHubUnavailableError(
      `\`gh ${args.slice(0, 2).join(' ')}\` failed: ${firstErrorLine(err)}`,
    );
  }
}

/**
 * Runs a long-lived read-only `gh` command, such as `gh event listen`, and returns its exit
 * status and output instead of throwing: there, a non-zero status can be an answer (8 means its
 * own --timeout passed). It has no timeout of its own unless given one, so pass the command's. In a cloud session,
 * a command it can't answer there still throws.
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number, input?: string }} [options]
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
export function ghStatus(args, { cwd = process.cwd(), env = process.env, timeout, input } = {}) {
  const text = publicGhText(args, input);
  if (usesRest(env)) {
    try {
      return { status: 0, stdout: runGh(text.args, cwd, env, text.input, timeout), stderr: '' };
    } catch (err) {
      if (err instanceof GitHubUnavailableError) throw err;
      const failure = /** @type {{ status?: number, stdout?: string, stderr?: string }} */ (err);
      return {
        status: failure.status ?? 1,
        stdout: String(failure.stdout ?? ''),
        // A failed check is an answer: it has a status and says nothing on stderr.
        stderr: failure.status ? String(failure.stderr ?? '') : firstErrorLine(err),
      };
    }
  }
  const [command, prefix] = ghCommand(env);
  /** @param {string} file */
  const run = (file) =>
    spawnSync(file, [...prefix, ...text.args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      ...(input === undefined ? {} : { input: text.input }),
      maxBuffer: 64 * 1024 * 1024,
      timeout,
      windowsHide: true,
    });
  let result = run(command);
  const fallback = windowsGhPath(env);
  const missing = /** @type {{ code?: string } | undefined} */ (result.error)?.code === 'ENOENT';
  if (command === 'gh' && missing && fallback) result = run(fallback);
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr || result.error?.message || '',
  };
}

/**
 * The program to run for `gh`, and any arguments before gh's own.
 * @param {NodeJS.ProcessEnv} env
 * @returns {[string, string[]]}
 */
function ghCommand(env) {
  const bin = env.FACTORY_GH_BIN || 'gh';
  return /\.(c|m)?js$/.test(bin) ? [process.execPath, [bin]] : [bin, []];
}

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @param {string} [input]
 * @param {number} [timeout]  for each call
 * @returns {string}
 */
function runGh(args, cwd, env, input, timeout = TIMEOUT) {
  if (!usesRest(env)) return startGh(args, cwd, env, input, timeout);
  const run = (
    /** @type {string[]} */ a,
    /** @type {string | undefined} */ sent,
    /** @type {boolean | undefined} */ wait,
  ) => startGh(a, cwd, env, sent, wait ? 0 : timeout);
  return restGh(args, { run, cwd, env, input });
}

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @param {string} [input]
 * @param {number} [timeout]
 * @returns {string}
 */
function startGh(args, cwd, env, input, timeout = TIMEOUT) {
  const [command, prefix] = ghCommand(env);
  /** @param {string} file */
  const run = (file) =>
    execFileSync(file, [...prefix, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      ...(input === undefined ? {} : { input }),
      maxBuffer: 64 * 1024 * 1024,
      timeout,
    });
  try {
    return run(command);
  } catch (err) {
    // On Windows, a process started before gh was installed keeps a PATH without it. Fall back
    // to the installer's default location rather than reporting gh as missing.
    const fallback = windowsGhPath(env);
    if (command === 'gh' && /** @type {{ code?: string }} */ (err).code === 'ENOENT' && fallback) {
      return run(fallback);
    }
    throw err;
  }
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | null}
 */
function windowsGhPath(env) {
  if (process.platform !== 'win32') return null;
  const path = join(env.ProgramFiles || 'C:\\Program Files', 'GitHub CLI', 'gh.exe');
  return existsSync(path) ? path : null;
}

/**
 * @param {unknown} err
 * @returns {string}
 */
function firstErrorLine(err) {
  const failure = /** @type {{ stderr?: string | Buffer, message?: string }} */ (err);
  return String(failure.stderr || failure.message || err)
    .trim()
    .split('\n')[0];
}

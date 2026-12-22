// @ts-check
// The guard's only network calls: read-only `gh` lookups of a PR's base branch and a run's
// workflow. Any failure is reported, never guessed, so the rules can fail closed.
// FACTORY_GH_BIN replaces gh in tests (a .mjs path runs with node).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** @typedef {{ ok: true, value: string } | { ok: false, error: string }} Lookup */

const TIMEOUT_MS = 8000;

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @returns {Lookup}
 */
function runGh(args, cwd, env) {
  const bin = env.FACTORY_GH_BIN || 'gh';
  const [command, pre] = /\.m?js$/.test(bin) ? [process.execPath, [bin]] : [bin, []];
  /** @type {import('node:child_process').SpawnSyncOptionsWithStringEncoding} */
  const options = { cwd, env, encoding: 'utf8', timeout: TIMEOUT_MS, windowsHide: true };
  let result = spawnSync(command, [...pre, ...args], options);
  const missing =
    /** @type {NodeJS.ErrnoException | undefined} */ (result.error)?.code === 'ENOENT';
  if (missing && !env.FACTORY_GH_BIN && process.platform === 'win32') {
    const installed = join(env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI', 'gh.exe');
    if (existsSync(installed)) result = spawnSync(installed, args, options);
  }
  if (result.error) {
    const code = /** @type {NodeJS.ErrnoException} */ (result.error).code;
    if (code === 'ETIMEDOUT') return { ok: false, error: 'gh timed out' };
    if (code === 'ENOENT')
      return { ok: false, error: existsSync(cwd) ? 'gh not found' : 'folder not found' };
    return { ok: false, error: result.error.message };
  }
  if (result.status !== 0) {
    const line =
      String(result.stderr ?? '')
        .split('\n')
        .find((l) => l.trim()) ?? `exit ${result.status}`;
    return { ok: false, error: line.trim().slice(0, 160) };
  }
  const value = String(result.stdout ?? '').trim();
  return value ? { ok: true, value } : { ok: false, error: 'gh returned nothing' };
}

/**
 * The REST endpoint for a PR named by number or by URL, or null when only `gh pr view` can find
 * it (a branch, the current branch's PR, or a repo on another host).
 * @param {string | null} selector
 * @param {string | null} repo
 * @returns {string | null}
 */
export function prEndpoint(selector, repo) {
  if (!selector) return null;
  const url = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(
    selector,
  );
  if (url) return `repos/${url[1]}/${url[2]}/pulls/${url[3]}`;
  const number = /^\d+$/.exec(selector);
  if (!number) return null;
  if (!repo) return `repos/{owner}/{repo}/pulls/${selector}`; // gh fills these in from the checkout
  const named = /^(?:github\.com\/)?([\w.-]+)\/([\w.-]+)$/.exec(repo);
  return named ? `repos/${named[1]}/${named[2]}/pulls/${selector}` : null;
}

/**
 * The base branch of a pull request (`selector` is a number, URL or branch; null means the
 * current branch's PR). A number or URL is looked up over REST, because cloud sessions refuse
 * GitHub's GraphQL, which `gh pr view` uses (CP8); a branch still needs `gh pr view`. One lookup
 * only: two in a row could outlast the hook's timeout, and a hook that times out allows the call.
 * @param {string | null} selector
 * @param {{ cwd: string, repo: string | null, env?: NodeJS.ProcessEnv }} where
 * @returns {Lookup}
 */
export function prBase(selector, { cwd, repo, env = process.env }) {
  const endpoint = prEndpoint(selector, repo);
  if (endpoint) return runGh(['api', endpoint, '--jq', '.base.ref'], cwd, env);
  const args = ['pr', 'view'];
  if (selector) args.push(selector);
  if (repo) args.push('--repo', repo);
  args.push('--json', 'baseRefName', '--jq', '.baseRefName');
  return runGh(args, cwd, env);
}

/**
 * The workflow name and file of a run, e.g. `release .github/workflows/release.yml`.
 * @param {string} runId
 * @param {{ cwd: string, repo: string | null, env?: NodeJS.ProcessEnv }} where
 * @returns {Lookup}
 */
export function runWorkflow(runId, { cwd, repo, env = process.env }) {
  const args = ['run', 'view', runId];
  if (repo) args.push('--repo', repo);
  args.push('--json', 'workflowName,path', '--jq', '.workflowName + " " + .path');
  return runGh(args, cwd, env);
}

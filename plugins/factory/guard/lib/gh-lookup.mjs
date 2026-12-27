// @ts-check
// The guard's only network calls: read-only `gh` lookups of a PR's base branch and a run's
// workflow. Any failure is reported, never guessed, so the rules can fail closed. All the lookups
// of one guard call share a time budget, because a hook that times out allows the call.
// FACTORY_GH_BIN replaces gh in tests (a .mjs path runs with node), and
// FACTORY_LOOKUP_BUDGET_MS shortens the budget.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** @typedef {{ ok: true, value: string } | { ok: false, error: string }} Lookup */

const TIMEOUT_MS = 8000;
/** All lookups together, from process start. The hook's own timeout is 15 s. */
export const BUDGET_MS = 10000;

/**
 * The time one guard call has left for lookups, in ms. The environment can only shorten it.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {() => number} [now]  ms since the process started
 * @returns {() => number}
 */
export function lookupBudget(env = process.env, now = () => performance.now()) {
  const budget = Math.min(Number(env.FACTORY_LOOKUP_BUDGET_MS) || BUDGET_MS, BUDGET_MS);
  return () => budget - now();
}

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @param {() => number} left  ms left for this guard call's lookups
 * @returns {Lookup}
 */
function runGh(args, cwd, env, left) {
  // spawnSync reads a timeout of 0 as no timeout at all.
  const timeout = Math.min(TIMEOUT_MS, Math.floor(left()));
  if (timeout < 1)
    return {
      ok: false,
      error: 'no time left for another gh lookup; run fewer guarded commands at once',
    };
  const bin = env.FACTORY_GH_BIN || 'gh';
  const [command, pre] = /\.m?js$/.test(bin) ? [process.execPath, [bin]] : [bin, []];
  /** @type {import('node:child_process').SpawnSyncOptionsWithStringEncoding} */
  const options = {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    windowsHide: true,
  };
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

/** `owner/name`, or with github.com in front: the only repos a REST path is built from. */
export const REPO = /^(?:github\.com\/)?([\w.-]+)\/([\w.-]+)$/;

/**
 * The `repos/<owner>/<name>` that starts a REST path. With no repo named, gh fills {owner} and
 * {repo} in from the checkout. Null for a repo it can't read, or one on another host.
 * @param {string | null} repo
 * @returns {string | null}
 */
function repoPath(repo) {
  if (!repo) return 'repos/{owner}/{repo}';
  const named = REPO.exec(repo);
  return named ? `repos/${named[1]}/${named[2]}` : null;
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
  const base = repoPath(repo);
  return base ? `${base}/pulls/${selector}` : null;
}

/**
 * The base branch of a pull request (`selector` is a number, URL or branch; null means the
 * current branch's PR). A number or URL is looked up over REST, because cloud sessions refuse
 * GitHub's GraphQL, which `gh pr view` uses (CP8); a branch still needs `gh pr view`. One lookup
 * only, to spend as little of the budget as possible.
 * @param {string | null} selector
 * @param {{ cwd: string, repo: string | null, env?: NodeJS.ProcessEnv, left?: () => number }} where
 * @returns {Lookup}
 */
export function prBase(selector, { cwd, repo, env = process.env, left = lookupBudget(env) }) {
  const endpoint = prEndpoint(selector, repo);
  if (endpoint) return runGh(['api', endpoint, '--jq', '.base.ref'], cwd, env, left);
  const args = ['pr', 'view'];
  if (selector) args.push(selector);
  if (repo) args.push('--repo', repo);
  args.push('--json', 'baseRefName', '--jq', '.baseRefName');
  return runGh(args, cwd, env, left);
}

/**
 * The workflow name and file of a run, one per line: `release`, then
 * `.github/workflows/release.yml`. Looked up over REST, like `prBase` (`gh run view` has no field
 * for the file). Only a number is a run id, and an answer without both is a failure.
 * @param {string} runId
 * @param {{ cwd: string, repo: string | null, env?: NodeJS.ProcessEnv, left?: () => number }} where
 * @returns {Lookup}
 */
export function runWorkflow(runId, { cwd, repo, env = process.env, left = lookupBudget(env) }) {
  if (!/^\d+$/.test(runId)) return { ok: false, error: "that isn't a run id" };
  const base = repoPath(repo);
  if (!base) return { ok: false, error: "the repo couldn't be read; name it as owner/repo" };
  const endpoint = `${base}/actions/runs/${runId}`;
  const run = runGh(['api', endpoint, '--jq', '.name, .path'], cwd, env, left);
  // gh prints a missing field as an empty line, which the trim removes.
  if (!run.ok || /^.+\n.+$/.test(run.value)) return run;
  return { ok: false, error: "gh didn't give both the workflow's name and its file" };
}

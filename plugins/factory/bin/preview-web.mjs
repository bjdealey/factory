#!/usr/bin/env node
// @ts-check
// The ship contract's `preview` step for web (SPEC-ship-web): is staging running <sha> yet?
// Staging deploys itself from develop through Railway's GitHub trigger, so this only reads:
// it polls staging's /healthz until it reports the SHA, for up to 15 minutes.
//
// The staging URL comes from --url, else $STAGING_URL, else the product repo's STAGING_URL
// Actions variable (`gh variable get`), which the ship-web setup steps set.
//
// Prints {"kind":"url","url":…,"sha":…,"ready":true|false,"detail":…} on stdout.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { waitForSha } from '../templates/web/scripts/smoke-web.mjs';
import { GitHubUnavailableError, ghRun } from './lib/gh.mjs';

const USAGE = `usage: node preview-web.mjs --sha <sha> [--repo <owner/name> | --url <staging url>]
                             [--timeout <seconds>] [--interval <seconds>]
  --sha       the commit staging should be running (omit to check staging answers at all)
  --repo      read the staging URL from this repo's STAGING_URL variable (default: this repo's)
  --url       use this staging URL instead
  --timeout   how long to wait, in seconds (default 900, the 15 minutes Verify allows)
exit codes: 0 ready, 1 not ready in time, 2 bad usage, 4 GitHub unreachable or no STAGING_URL`;

/**
 * @typedef {object} Preview
 * @property {'url'} kind
 * @property {string} url
 * @property {string} sha
 * @property {boolean} ready
 * @property {string} detail
 */

/**
 * @param {string | undefined} repo
 * @param {NodeJS.ProcessEnv} env
 */
function stagingUrl(repo, env) {
  if (env.STAGING_URL) return env.STAGING_URL;
  const args = ['variable', 'get', 'STAGING_URL', ...(repo ? ['--repo', repo] : [])];
  try {
    return ghRun(args, { env }).trim();
  } catch (err) {
    if (err instanceof GitHubUnavailableError && /not found|404/i.test(err.message)) {
      throw new GitHubUnavailableError(
        `${repo ?? 'this repo'} has no STAGING_URL variable yet: run /factory:setup for the ship-web steps`,
      );
    }
    throw err;
  }
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<number>}
 */
export async function main(argv, env = process.env) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        sha: { type: 'string', default: '' },
        repo: { type: 'string' },
        url: { type: 'string' },
        timeout: { type: 'string', default: '900' },
        interval: { type: 'string', default: '10' },
      },
    }));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n${USAGE}\n`);
    return 2;
  }
  const timeout = Number(values.timeout);
  const interval = Number(values.interval);
  const bad =
    (values.sha && !/^[0-9a-f]{7,40}$/.test(values.sha)) ||
    (values.repo && !/^[\w.-]+\/[\w.-]+$/.test(values.repo)) ||
    (values.url && !/^https?:\/\/[^\s]+$/.test(values.url)) ||
    !(timeout >= 0) ||
    !(interval > 0);
  if (bad) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }

  let url;
  try {
    url = values.url ?? stagingUrl(values.repo, env);
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    process.stderr.write(`preview-web: ${err.message}\n`);
    return 4;
  }
  if (!/^https?:\/\/[^\s]+$/.test(url)) {
    process.stderr.write(`preview-web: the staging URL "${url}" isn't an http(s) URL\n`);
    return 4;
  }

  const check = await waitForSha(url, values.sha, {
    timeoutMs: timeout * 1000,
    intervalMs: interval * 1000,
  });
  /** @type {Preview} */
  const preview = { kind: 'url', url, sha: values.sha, ready: check.ok, detail: check.detail };
  process.stdout.write(`${JSON.stringify(preview)}\n`);
  return check.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}

#!/usr/bin/env node
// @ts-check
// The ship contract's `preview` step for web (SPEC-ship-web): is staging running <sha> yet?
// Staging deploys itself from develop through Railway's GitHub trigger, so this only reads:
// it polls staging's /healthz until it reports the SHA, for up to 15 minutes.
//
// The staging URL comes from --url, else from where lib/staging-url.mjs finds it: $STAGING_URL,
// the product repo's STAGING_URL Actions variable, or in a cloud session its newest deployment.
//
// With --print-url it only prints that address, for `STAGING_URL=$(...)`. Otherwise it
// prints {"kind":"url","url":…,"sha":…,"ready":true|false,"detail":…} on stdout, with "problem"
// when waiting can't help: "network" (this session may not reach it) or "address" (nothing there
// answers as staging).
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { waitForSha } from '../templates/web/scripts/smoke-web.mjs';
import { GitHubUnavailableError } from './lib/gh.mjs';
import { usesRest } from './lib/gh-rest.mjs';
import { NoStagingUrlError, networkBlocks, stagingUrl } from './lib/staging-url.mjs';

const USAGE = `usage: node preview-web.mjs --sha <sha> [--repo <owner/name> | --url <staging url>]
                             [--timeout <seconds>] [--interval <seconds>]
       node preview-web.mjs --print-url [--repo <owner/name>]
  --sha       the commit staging should be running (omit to check staging answers at all)
  --repo      whose staging to look up (default: this repo's)
  --print-url print the staging URL and stop, without asking staging anything
  --url       use this staging URL instead
  --timeout   how long to wait, in seconds (default 900, the 15 minutes Verify allows)
exit codes: 0 ready, 1 not ready in time, 2 bad usage, 3 no staging URL found, 4 GitHub unreachable`;

/**
 * @typedef {object} Preview
 * @property {'url'} kind
 * @property {string} url
 * @property {string} sha
 * @property {boolean} ready
 * @property {string} detail
 * @property {'network' | 'address'} [problem]
 */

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
        'print-url': { type: 'boolean', default: false },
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
    const none = err instanceof NoStagingUrlError;
    if (!none && !(err instanceof GitHubUnavailableError)) throw err;
    process.stderr.write(`preview-web: ${err.message}\n`);
    return none ? 3 : 4;
  }
  if (!/^https?:\/\/[^\s]+$/.test(url)) {
    process.stderr.write(`preview-web: the staging URL "${url}" isn't an http(s) URL\n`);
    return 3;
  }
  if (values['print-url']) {
    process.stdout.write(`${url}\n`);
    return 0;
  }

  /** @param {{ ok: boolean, detail: string }} check @param {Preview['problem']} [problem] */
  const report = (check, problem) => {
    /** @type {Preview} */
    const preview = {
      ...{ kind: 'url', url, sha: values.sha, ready: check.ok, detail: check.detail },
      ...(problem ? { problem } : {}),
    };
    process.stdout.write(`${JSON.stringify(preview)}\n`);
    return check.ok ? 0 : 1;
  };
  if (usesRest(env) && (await networkBlocks(url, env))) {
    const { host } = new URL(url);
    return report({ ok: false, detail: `this session's network doesn't allow ${host}` }, 'network');
  }
  const check = await waitForSha(url, values.sha, {
    timeoutMs: timeout * 1000,
    intervalMs: interval * 1000,
  });
  // Staging that runs another commit says which. Anything else there isn't this product's staging.
  const other = /: reports [0-9a-f]{7}/.test(check.detail);
  return report(check, check.ok || other ? undefined : 'address');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Node's fetch leaves a cloud session's proxy aside, and then finds no host at all, unless it was
  // started with this variable.
  if (usesRest(process.env) && !process.env.NODE_USE_ENV_PROXY) {
    const command = ['--disable-warning=UNDICI-EHPA', fileURLToPath(import.meta.url)];
    const { status } = spawnSync(process.execPath, [...command, ...process.argv.slice(2)], {
      env: { ...process.env, NODE_USE_ENV_PROXY: '1' },
      stdio: 'inherit',
    });
    process.exitCode = status ?? 1;
  } else {
    process.exitCode = await main(process.argv.slice(2));
  }
}

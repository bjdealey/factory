#!/usr/bin/env node
// @ts-check
// Checks names for a product: how they are built, and the App Store, domains and GitHub (lib/name-check.mjs).
// It only looks things up: it registers and reserves nothing.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MAX_NAMES, checkNames } from './lib/name-check.mjs';

const USAGE = `usage: node name-check.mjs --names "<name>,<name>,…" --platform <web|mobile|extension> [--countries gb,us] [--offline]
  --names      at most ${MAX_NAMES}, as people would see them
  --countries  the App Store's countries to search (default: gb,us)
  --offline    only how each name is built, without a lookup
  Prints JSON: {checked, names: [{name, slug, out, warnings, appStore, domains, github, unknown}]}. What is in \`out\` rules
  a name out. What is in \`unknown\` got no answer: that says nothing about whether the name is taken.
exit codes: 0 done, 2 bad usage`;

/** @param {string | undefined} text */
const list = (text) => [
  ...new Set(
    (text ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  ),
];

// Apple's search takes about 20 requests a minute from one address, which in a cloud session others use too. It then
// refuses for some seconds, at random. So ask slowly and more than once, but end before a command's two minutes do.
const APPLE_PAUSE = 3200;
const LAST_TRY = Date.now() + 95_000;
let nextApple = 0;

/** @param {number} ms */
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** How often a host couldn't be reached at all, as when the network doesn't allow it. @type {Map<string, number>} */
const unreachable = new Map();

/** Asks again after a pause when a service refuses for a moment. @type {import('./lib/name-check.mjs').Get} */
async function get(url) {
  const { hostname } = new URL(url);
  const apple = hostname === 'itunes.apple.com';
  for (let left = apple ? 5 : 2; left > 0; left -= 1) {
    const failures = unreachable.get(hostname) ?? 0;
    if (failures >= 2 || Date.now() > LAST_TRY) break;
    if (apple) {
      await pause(Math.max(0, nextApple - Date.now()));
      nextApple = Date.now() + APPLE_PAUSE;
    }
    const answer = await ask(url).catch(() => null);
    if (answer && (answer.status === 200 || answer.status === 404)) return answer;
    if (!answer) unreachable.set(hostname, failures + 1);
    else if (!apple) await pause(1500);
  }
  throw new Error(`no answer from ${hostname}`);
}

/** @type {import('./lib/name-check.mjs').Get} */
async function ask(url) {
  const response = await fetch(url, {
    headers: { accept: 'application/json, application/rdap+json' },
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON, such as a registry's empty "not found": the status says enough.
  }
  return { status: response.status, json };
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        names: { type: 'string' },
        platform: { type: 'string' },
        countries: { type: 'string', default: 'gb,us' },
        offline: { type: 'boolean', default: false },
      },
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  const names = list(values.names);
  const countries = list(values.countries);
  if (
    !names.length ||
    names.length > MAX_NAMES ||
    !['web', 'mobile', 'extension'].includes(values.platform ?? '') ||
    !countries.length ||
    countries.some((country) => !/^[a-z]{2}$/.test(country))
  ) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const { env } = process;
  // Node's fetch uses a proxy, such as a cloud session's, only when this is set as it starts.
  if (!values.offline && (env.HTTPS_PROXY || env.https_proxy) && !env.NODE_USE_ENV_PROXY) {
    const again = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), ...process.argv.slice(2)],
      { env: { ...env, NODE_USE_ENV_PROXY: '1' }, stdio: 'inherit' },
    );
    return again.status ?? 1;
  }
  const results = await checkNames(names, {
    platform: /** @type {string} */ (values.platform),
    countries,
    get: values.offline ? undefined : get,
  });
  const checked = new Date().toISOString().slice(0, 10);
  process.stdout.write(`${JSON.stringify({ checked, names: results }, null, 2)}\n`);
  return 0;
}

process.exitCode = await main();

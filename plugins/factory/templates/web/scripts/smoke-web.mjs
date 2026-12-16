// @ts-check
// The ship contract's `smoke` step for web: is <url> serving <sha>, and does it work?
//
//   node scripts/smoke-web.mjs <url> <sha> [--timeout <seconds>] [--title <text>] [--no-e2e]
//
// 1. Polls <url>/healthz until it reports <sha> (default: wait up to 600 s).
// 2. Checks <url>/ answers 200 with the app's <title> (from apps/web/index.html, or --title).
// 3. Runs the Playwright specs tagged @smoke against <url> (skip with --no-e2e).
//
// Prints {"ok": true|false, "checks": [{ "name", "ok", "detail" }]} on stdout; progress goes to
// stderr. Exits 0 when every check passed, 1 when one failed, 2 on bad arguments.
// release.yml runs it after each production deploy; an agent may run it against staging.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE =
  'usage: node scripts/smoke-web.mjs <url> <sha> [--timeout <seconds>] [--title <text>] [--no-e2e]';

// (No double-brace object types in this file: the template renderer would read them as placeholders.)
/**
 * @typedef {object} Check
 * @property {string} name
 * @property {boolean} ok
 * @property {string} detail
 */
/**
 * @typedef {object} Health
 * @property {string} [status]
 * @property {string} [sha]
 */
/**
 * @typedef {object} Wait
 * @property {number} timeoutMs
 * @property {number} intervalMs
 */

/** @param {string} html */
const titleOf = (html) => /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim();

/** @param {unknown} error */
const reason = (error) =>
  error instanceof Error
    ? `${error.message}${error.cause instanceof Error ? ` (${error.cause.message})` : ''}`
    : String(error);

/**
 * Polls <base>/healthz until it answers status "ok" with <sha> (a prefix of 7 or more is
 * enough), or until the timeout. With an empty sha, any healthy answer will do. The factory's
 * preview-web.mjs uses this too.
 * @param {string} base
 * @param {string} sha
 * @param {Wait} wait
 * @returns {Promise<Check>}
 */
export async function waitForSha(base, sha, { timeoutMs, intervalMs }) {
  const deadline = Date.now() + timeoutMs;
  /** @type {string} */
  let last;
  for (;;) {
    try {
      const res = await fetch(new URL('/healthz', base), {
        headers: { 'cache-control': 'no-cache' },
        signal: AbortSignal.timeout(10_000),
      });
      const body = /** @type {Health} */ (await res.json().catch(() => ({})));
      const seen = typeof body.sha === 'string' ? body.sha : '';
      const matches = !sha || seen === sha || (sha.length >= 7 && seen.startsWith(sha));
      if (res.ok && body.status === 'ok' && matches) {
        return { name: 'healthz', ok: true, detail: `reports ${seen}` };
      }
      last = !res.ok
        ? `HTTP ${res.status}`
        : body.status !== 'ok'
          ? `status is ${JSON.stringify(body.status ?? null)}`
          : `reports ${seen || 'no sha'}, waiting for ${sha}`;
    } catch (error) {
      last = reason(error);
    }
    if (Date.now() >= deadline) {
      return {
        name: 'healthz',
        ok: false,
        detail: `gave up after ${Math.round(timeoutMs / 1000)} s: ${last}`,
      };
    }
    console.error(`smoke: /healthz ${last}`);
    await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())));
  }
}

/**
 * @param {string} base
 * @param {string} title
 * @returns {Promise<Check>}
 */
async function checkHome(base, title) {
  try {
    const res = await fetch(new URL('/', base), { signal: AbortSignal.timeout(15_000) });
    const seen = titleOf(await res.text());
    if (!res.ok) return { name: 'home', ok: false, detail: `HTTP ${res.status}` };
    if (seen !== title) {
      return { name: 'home', ok: false, detail: `title is "${seen ?? ''}", want "${title}"` };
    }
    return { name: 'home', ok: true, detail: `200, title "${seen}"` };
  } catch (error) {
    return { name: 'home', ok: false, detail: reason(error) };
  }
}

/**
 * @param {string} base
 * @returns {Check}
 */
function runE2e(base) {
  const result = spawnSync('pnpm exec playwright test --grep @smoke', {
    shell: true,
    stdio: ['ignore', 2, 2],
    env: { ...process.env, E2E_BASE_URL: base },
    timeout: 10 * 60_000,
  });
  return result.status === 0
    ? { name: 'e2e', ok: true, detail: 'Playwright @smoke specs passed' }
    : { name: 'e2e', ok: false, detail: `Playwright @smoke specs failed (exit ${result.status})` };
}

/** @param {string[]} argv */
export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        timeout: { type: 'string', default: '600' },
        interval: { type: 'string', default: '5' },
        title: { type: 'string' },
        'no-e2e': { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    console.error(`${reason(error)}\n${USAGE}`);
    return 2;
  }
  const [url, sha, ...extra] = parsed.positionals;
  const timeout = Number(parsed.values.timeout);
  const interval = Number(parsed.values.interval);
  if (!url || !sha || extra.length || !/^https?:\/\//.test(url) || !/^[\w.-]+$/.test(sha)) {
    console.error(USAGE);
    return 2;
  }
  if (!(timeout >= 0) || !(interval > 0)) {
    console.error(`--timeout and --interval take seconds\n${USAGE}`);
    return 2;
  }
  let title = parsed.values.title;
  if (title === undefined) {
    const index = new URL('../apps/web/index.html', import.meta.url);
    title = titleOf(readFileSync(index, 'utf8')) ?? '';
  }

  /** @type {Check[]} */
  const checks = [];
  checks.push(
    await waitForSha(url, sha, { timeoutMs: timeout * 1000, intervalMs: interval * 1000 }),
  );
  if (checks[0]?.ok) {
    checks.push(await checkHome(url, title));
    if (!parsed.values['no-e2e']) checks.push(runE2e(url));
  }
  const ok = checks.every((c) => c.ok);
  for (const c of checks) console.error(`smoke: ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`);
  console.log(JSON.stringify({ ok, checks }));
  return ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}

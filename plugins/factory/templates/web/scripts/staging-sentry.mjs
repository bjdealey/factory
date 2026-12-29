// @ts-check
// Does an error on staging reach Sentry? staging-sentry.yml runs this once staging has deployed.
//
//   node scripts/staging-sentry.mjs --sha <commit> --id <digits> [--timeout <s>] [--interval <s>]
//
// 1. Checks that staging runs <commit>.
// 2. Posts one test error to staging, marked with <id>.
// 3. Asks Sentry for it, for up to 3 minutes in all, and checks its release and environment.
//
// Exits 0 when it arrived, 1 when it didn't or is wrong, 2 on a wrong or missing setting, and 3
// when Sentry can't be read, which isn't the product's fault. The log is public, so it never
// says a token, the staging address or anything from an event: only the messages written here.
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE =
  'usage: node scripts/staging-sentry.mjs --sha <full commit> --id <1 to 20 digits> [--timeout <seconds>] [--interval <seconds>]';
const SETTINGS = ['STAGING_URL', 'SENTRY_ORG', 'SENTRY_PROJECT', 'SENTRY_READ_TOKEN'];
/** Pages of recent events to look through; the test error is among the newest. */
const MAX_PAGES = 5;
export const TIMEOUT_SECONDS = 180;

/**
 * @typedef {object} Outcome
 * @property {0 | 1 | 2 | 3} code
 * @property {string} detail
 */
/**
 * @typedef {object} Tag
 * @property {string} key
 * @property {string | null} value
 */
/**
 * @typedef {object} SentryEvent
 * @property {string} [title]
 * @property {string} [message]
 * @property {Tag[]} [tags]
 */
/**
 * @typedef {object} Options
 * @property {string} sha
 * @property {string} id
 * @property {string} stagingUrl
 * @property {string} sentryUrl
 * @property {string} org
 * @property {string} project
 * @property {string} token
 * @property {number} timeoutMs
 * @property {number} intervalMs
 */

/** @param {string} detail @returns {Outcome} */
const failed = (detail) => ({ code: 1, detail });
/** @param {string} detail @returns {Outcome} */
const unreadable = (detail) => ({
  code: 3,
  detail: `Sentry can't be read, so the test error wasn't checked: ${detail}`,
});

/**
 * A request that gives up after 10 seconds, or at the deadline if that's sooner.
 * @param {string | URL} url
 * @param {number} deadline
 * @param {RequestInit} [init]
 * @returns {Promise<Response | null>}
 */
const request = (url, deadline, init = {}) => {
  const left = Math.min(10_000, Math.max(1, deadline - Date.now()));
  return fetch(url, { ...init, signal: AbortSignal.timeout(left) }).catch(() => null);
};

/**
 * The next page from a Link header, only on the same origin: the token must not go elsewhere.
 * @param {string | null} header
 * @param {string} origin
 */
function nextPage(header, origin) {
  for (const part of (header ?? '').split(/,\s*(?=<)/)) {
    const match = /^<([^>]+)>(.*)$/.exec(part.trim());
    if (!match || !/rel="next"/.test(match[2]) || !/results="true"/.test(match[2])) continue;
    if (URL.canParse(match[1]) && new URL(match[1]).origin === new URL(origin).origin) {
      return match[1];
    }
  }
  return null;
}

/**
 * One look for the test error in Sentry: the event, null if it isn't there yet, or an outcome.
 * @param {Options} options
 * @param {number} deadline
 * @returns {Promise<{ event: SentryEvent | null } | { outcome: Outcome, final: boolean }>}
 */
async function findEvent({ id, sentryUrl, org, project, token }, deadline) {
  const mine = new RegExp(`factory staging check ${id}(?!\\d)`);
  const path = `/api/0/projects/${encodeURIComponent(org)}/${encodeURIComponent(project)}/events/`;
  /** @type {string | null} */
  let url = `${sentryUrl}${path}?statsPeriod=1h`;
  for (let page = 0; url && page < MAX_PAGES && (page === 0 || Date.now() < deadline); page += 1) {
    const res = await request(url, deadline, { headers: { Authorization: `Bearer ${token}` } });
    if (!res) return { outcome: unreadable('no answer from its API.'), final: false };
    if (res.status === 401 || res.status === 403) {
      const detail = `it answered ${res.status}. Check that SENTRY_READ_TOKEN is current and has project:read.`;
      return { outcome: unreadable(detail), final: true };
    }
    if (res.status === 404) {
      const detail =
        'Sentry has no such project for this token: check SENTRY_ORG, SENTRY_PROJECT and SENTRY_URL.';
      return { outcome: { code: 2, detail }, final: true };
    }
    const events = res.ok ? await res.json().catch(() => null) : null;
    if (!Array.isArray(events)) {
      return { outcome: unreadable(`it answered ${res.status}.`), final: false };
    }
    const event = events.find((e) => mine.test(`${e?.title ?? ''}\n${e?.message ?? ''}`));
    if (event) return { event };
    url = nextPage(res.headers.get('link'), sentryUrl);
  }
  return { event: null };
}

/**
 * @param {Options} options
 * @returns {Promise<Outcome>}
 */
export async function checkStaging(options) {
  const { sha, id, stagingUrl, timeoutMs, intervalMs } = options;
  const deadline = Date.now() + timeoutMs;

  const health = await request(new URL('/healthz', stagingUrl), deadline);
  if (!health) return failed("Staging can't be reached.");
  const body = await health.json().catch(() => null);
  if (!health.ok || body?.sha !== sha) {
    return failed(`Staging runs another commit than ${sha}, or isn't healthy.`);
  }

  let busy = false;
  for (;;) {
    const res = await request(new URL(`/api/debug-sentry?id=${id}`, stagingUrl), deadline, {
      method: 'POST',
    });
    // After a 429, no answer means the deadline cut this request off.
    if (!res && !busy) return failed("Staging can't be reached.");
    if (res?.status === 202) break;
    if (res?.status === 404) {
      return failed('Staging has no test route (POST /api/debug-sentry), or runs as production.');
    }
    if (res && res.status !== 429) {
      return failed(`Staging answered ${res.status} to the test error.`);
    }
    busy = true;
    if (Date.now() + intervalMs > deadline) {
      return failed(
        'Staging kept answering 429 to the test error. It accepts 20 per process: redeploy staging, then try again.',
      );
    }
    await sleep(intervalMs);
  }

  // Failed looks since the last good one. A hiccup at the end doesn't excuse a missing event, but
  // the event may have arrived during a longer outage.
  let failures = Infinity;
  for (;;) {
    const look = await findEvent(options, deadline);
    failures = 'event' in look ? 0 : failures + 1;
    if ('event' in look && look.event) {
      const tags = new Map((look.event.tags ?? []).map((tag) => [tag.key, tag.value]));
      const wrong = [
        ...(tags.get('release') === sha ? [] : ['release']),
        ...(tags.get('environment') === 'staging' ? [] : ['environment']),
      ];
      if (!wrong.length) {
        return {
          code: 0,
          detail: 'The test error reached Sentry with its release and environment.',
        };
      }
      return failed(
        `The test error reached Sentry with the wrong ${wrong.join(' and ')}: check scripts/release.ts and the environment's name in Railway.`,
      );
    }
    if ('outcome' in look && look.final) return look.outcome;
    if (Date.now() + intervalMs > deadline) {
      if ('outcome' in look && failures > 2) return look.outcome;
      return failed(
        `The test error didn't arrive in Sentry in ${Math.round(timeoutMs / 1000)} seconds: check the DSN in sentry.config.json and the project's quota.`,
      );
    }
    await sleep(intervalMs);
  }
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<Outcome>}
 */
async function main(argv, env) {
  /** @returns {Outcome} */
  const usage = () => ({ code: 2, detail: USAGE });
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        sha: { type: 'string', default: '' },
        id: { type: 'string', default: '' },
        timeout: { type: 'string', default: String(TIMEOUT_SECONDS) },
        interval: { type: 'string', default: '10' },
      },
    }));
  } catch {
    return usage();
  }
  const timeout = Number(values.timeout);
  const interval = Number(values.interval);
  if (
    !/^[0-9a-f]{40}$/.test(values.sha) ||
    !/^\d{1,20}$/.test(values.id) ||
    !(timeout > 0) ||
    !(interval > 0)
  ) {
    return usage();
  }
  const missing = SETTINGS.filter((name) => !env[name]);
  if (missing.length) {
    return { code: 2, detail: `Not set: ${missing.join(', ')}. Run /factory:setup to see how.` };
  }
  const stagingUrl = env.STAGING_URL ?? '';
  const sentryUrl = (env.SENTRY_URL || 'https://sentry.io').replace(/\/+$/, '');
  const wrong = Object.entries({ STAGING_URL: stagingUrl, SENTRY_URL: sentryUrl })
    // Plain http only on this machine, for tests: anywhere else it would show the token.
    .filter(([, url]) => !URL.canParse(url) || !/^https:|^http:\/\/127\.0\.0\.1[:/]/.test(url))
    .map(([name]) => name);
  if (wrong.length) {
    return { code: 2, detail: `Not an https address: ${wrong.join(' and ')}.` };
  }
  return checkStaging({
    sha: values.sha,
    id: values.id,
    stagingUrl,
    sentryUrl,
    org: env.SENTRY_ORG ?? '',
    project: env.SENTRY_PROJECT ?? '',
    token: env.SENTRY_READ_TOKEN ?? '',
    timeoutMs: timeout * 1000,
    intervalMs: interval * 1000,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, detail } = await main(process.argv.slice(2), process.env);
  const command = {
    0: 'notice title=staging-sentry',
    1: 'error title=staging-sentry',
    2: 'error title=staging-sentry',
    3: 'warning title=sentry-unreadable',
  }[code];
  console.log(`::${command}::${detail}`);
  process.exitCode = code;
}

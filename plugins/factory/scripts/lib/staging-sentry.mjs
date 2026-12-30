// @ts-check
// Verify's Sentry check (spec R1): is Sentry set up, and does an error on staging reach it? The
// live part is the product's own staging-sentry.yml, which holds the read token; this starts it
// once staging runs the commit, and waits. Nothing here reads a secret's value.
import { NotReadableHereError, ghJson, ghRun } from './gh.mjs';
import { sleepSync } from './sleep.mjs';

export const WORKFLOW = 'staging-sentry';
export const TIMEOUT_MS = 15 * 60_000;
const FILE = `${WORKFLOW}.yml`;
const PATH = `.github/workflows/${FILE}`;
const AGAIN = 'run /factory:verify again';

/**
 * @typedef {object} SentryRun
 * @property {number} databaseId
 * @property {string} displayTitle
 * @property {string} status
 * @property {string} conclusion
 * @property {string} url
 *
 * @typedef {{ ok: boolean, detail: string, fix: string, warning: string }} SentryCheck
 *
 * @typedef {object} Options
 * @property {string} repo
 * @property {string} sha the commit staging runs, develop's HEAD
 * @property {(args: string[]) => string} git
 * @property {number} [timeoutMs]
 * @property {number} [intervalMs]
 */

/**
 * Text from a workflow's annotation, for a check's detail: on one line, short, and without what a
 * shell or GitHub would act on, as it goes into a ledger command and the public release PR.
 * @param {string} text
 */
const line = (text) =>
  text
    .replace(/[`$\\"<>@#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);

const CONFIG = 'sentry.config.json';
const SET_DSN = `put the Sentry project's DSN in ${CONFIG}, in a PR into develop`;

/** Whether develop names the Sentry project that errors go to. @param {Options['git']} git */
function hasDsn(git) {
  if (!hasFile(git, 'origin/develop', CONFIG)) return false;
  try {
    const dsn = JSON.parse(git(['show', `origin/develop:${CONFIG}`]))?.dsn;
    return typeof dsn === 'string' && dsn.startsWith('https://');
  } catch {
    // Not JSON: no DSN to read.
    return false;
  }
}

/**
 * Checks Sentry for a mobile product. Its preview has no DSN, so no test error can be sent from it:
 * this never blocks, and always says so in the release PR.
 * @param {Pick<Options, 'git'>} options
 * @returns {SentryCheck}
 */
export function checkMobileSentry({ git }) {
  const untested =
    "no test error was sent from the app, so nothing shows that Sentry gets the app's errors";
  const detail = hasDsn(git)
    ? `it has a DSN, but ${untested}`
    : `there is no DSN, so the app reports no errors, and ${untested}. To set it up, ${SET_DSN}`;
  return { ok: true, detail: `Sentry: ${detail}`, fix: '', warning: `sentry: ${detail}` };
}

/**
 * What Sentry's setup lacks, each with how to set it. Reads names, never a secret's value. In a
 * cloud session the names can't be read (`unread`), and then only the live run can tell.
 * @param {Options} options
 */
function missingSetup({ repo, git }) {
  /** @type {string[]} */
  const missing = [];
  if (!hasDsn(git)) missing.push(`the DSN: ${SET_DSN}`);
  let unread = false;
  /** Whether the repo has it, or can't say. @param {string} kind @param {string[]} wanted */
  const lacks = (kind, wanted) => {
    /** @type {{ name: string }[]} */
    let set;
    try {
      set = ghJson([kind, 'list', '--repo', repo, '--json', 'name']);
    } catch (err) {
      if (!(err instanceof NotReadableHereError)) throw err;
      unread = true;
      return [];
    }
    return wanted.filter((name) => !set.some((item) => item.name === name));
  };
  for (const name of lacks('variable', ['SENTRY_ORG', 'SENTRY_PROJECT'])) {
    const value = name === 'SENTRY_ORG' ? 'organization' : 'project';
    missing.push(`${name}: gh variable set ${name} --repo ${repo} --body <${value} slug>`);
  }
  if (lacks('secret', ['SENTRY_READ_TOKEN']).length) {
    missing.push(
      `SENTRY_READ_TOKEN, a Sentry token with only event:read and project:read: gh secret set SENTRY_READ_TOKEN --repo ${repo}`,
    );
  }
  return { missing, unread };
}

/** @param {Options['git']} git @param {string} ref @param {string} path */
const hasFile = (git, ref, path) =>
  git(['ls-tree', '--full-tree', '--name-only', ref, '--', path]).trim() !== '';

/**
 * The run's own annotations: the workflow says there why it failed, or that Sentry couldn't be read.
 * @param {string} repo
 * @param {number} run
 * @returns {{ title: string | null, message: string }[]}
 */
function annotations(repo, run) {
  const { jobs } = ghJson(['api', `repos/${repo}/actions/runs/${run}/jobs`]);
  return jobs.flatMap((/** @type {{ id: number }} */ job) =>
    ghJson(['api', `repos/${repo}/check-runs/${job.id}/annotations?per_page=100`]),
  );
}

/**
 * Checks Sentry for a web product whose staging runs `sha`. Throws GitHubUnavailableError when
 * GitHub can't be read. A failed run is replaced only by the next call, never retried here.
 * @param {Options} options
 * @returns {SentryCheck}
 */
export function checkSentry(options) {
  const { repo, sha, git, timeoutMs = TIMEOUT_MS, intervalMs = 30_000 } = options;
  const short = sha.slice(0, 7);
  /** @param {string} detail @param {string} [warning] @returns {SentryCheck} */
  const passed = (detail, warning = '') => ({ ok: true, detail, fix: '', warning });
  /** @param {string} detail @param {string} fix @returns {SentryCheck} */
  const blocked = (detail, fix) => ({ ok: false, detail, fix, warning: '' });

  const { missing, unread } = missingSetup(options);
  if (missing.length) {
    return blocked(
      `Sentry isn't set up: ${missing.length} thing(s) missing`,
      `Set up ${missing.join('; ')}. Then ${AGAIN}.`,
    );
  }
  // GitHub only starts a workflow by hand when its file is on the default branch.
  if (!hasFile(git, 'origin/main', PATH)) {
    const detail = `the live test was skipped, because ${PATH} isn't on main: errors on staging may not reach Sentry`;
    const setup = unread
      ? "a cloud session can't read whether Sentry is set up"
      : 'Sentry is set up';
    return passed(`${setup}; ${detail}`, `sentry: ${unread ? `${setup}, and ` : ''}${detail}`);
  }
  if (!hasFile(git, 'origin/develop', PATH)) {
    return blocked(
      `${PATH} is on main but not on develop`,
      `Restore it in a PR into develop, then ${AGAIN}.`,
    );
  }

  /** @returns {SentryRun[]} */
  const list = () =>
    ghJson([
      'run',
      'list',
      '--repo',
      repo,
      '--workflow',
      FILE,
      '--branch',
      'develop',
      '--event',
      'workflow_dispatch',
      '--limit',
      '20',
      '--json',
      'databaseId,displayTitle,status,conclusion,url',
    ]);
  /** The newest run for this commit with an id above `after`. @param {SentryRun[]} runs */
  const newest = (runs, after = 0) =>
    runs
      .filter((run) => run.displayTitle === `${WORKFLOW} ${sha}` && run.databaseId > after)
      .sort((a, b) => b.databaseId - a.databaseId)[0];

  const until = Date.now() + timeoutMs;
  const before = list();
  /** @type {SentryRun | undefined} */
  let run = newest(before);
  let after = 0;
  if (!run || (run.status === 'completed' && run.conclusion !== 'success')) {
    after = Math.max(0, ...before.map((r) => r.databaseId));
    ghRun(['workflow', 'run', FILE, '--repo', repo, '--ref', 'develop', '-f', `sha=${sha}`]);
    run = undefined;
  }
  while (run?.status !== 'completed' && Date.now() < until) {
    sleepSync(Math.min(intervalMs, Math.max(0, until - Date.now())));
    run = newest(list(), after);
  }
  if (run?.status !== 'completed') {
    const minutes = Math.round(timeoutMs / 60_000);
    return blocked(
      `${WORKFLOW} on ${short} hasn't finished after ${minutes} minutes${run ? ` (${run.url})` : ''}`,
      `Once it has, ${AGAIN}.`,
    );
  }

  const notes = annotations(repo, run.databaseId);
  if (run.conclusion === 'success') {
    const unreadable = notes.find((note) => note.title === 'sentry-unreadable');
    // The script says so itself when the event arrived. Success alone could be a changed workflow.
    if (!unreadable && notes.some((note) => note.title === WORKFLOW)) {
      return passed(`a test error from staging reached Sentry (${run.url})`);
    }
    const why = unreadable
      ? line(unreadable.message)
      : `${WORKFLOW} passed, but doesn't say that the test error reached Sentry.`;
    const detail = `${why} To test again, re-run ${run.url}, then ${AGAIN}`;
    return passed(detail, `sentry: ${detail}`);
  }
  const why = notes.find((note) => note.title === WORKFLOW)?.message;
  return blocked(
    `${WORKFLOW} failed on ${short}: ${why ? line(why) : `its run ended as ${run.conclusion}`} (${run.url})`,
    `Fix that, then ${AGAIN}: it starts a new test.`,
  );
}

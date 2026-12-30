#!/usr/bin/env node
// @ts-check
// The ship contract's `preview` step for a mobile product: did the app, built from <sha>, run on an
// emulator and a simulator? mobile-preview.yml does that for every push to develop, and writes one
// `factory:preview` line in each platform's job log. This waits for the run and reads those lines.
//
// It reads only the run, its jobs and their logs, through GitHub's API, so it works in a cloud
// session. Whatever isn't clearly a pass isn't ready.
//
// GitHub sometimes finds no machine for a job, mostly a Mac, and cancels it before it starts. That says
// nothing about the app, so this runs those jobs again itself. It re-runs nothing else.
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GitHubUnavailableError, NotReadableHereError, ghJson, ghRun } from './lib/gh.mjs';
import { PRODUCT_FILE, ProductError, parseProduct } from './lib/product.mjs';

const WORKFLOW = 'mobile-preview.yml';
/** GitHub starts a run within seconds of a push, so one that isn't there by then won't come. */
const NO_RUN_SECONDS = 600;
/** Reads that may fail in a row: a wait this long outlasts a short outage. */
const RETRIES = 5;
/** How often one wait has GitHub try again for a machine. GitHub looks for 15 minutes each time. */
const MACHINE_RETRIES = 3;
/** GitHub's own no, which asking again doesn't change. */
const REFUSED = /HTTP 4\d\d/;
/** What GitHub notes on a job that it found no machine for. */
const NO_MACHINE = /not acquired by Runner/i;

const USAGE = `usage: node preview-mobile.mjs --sha <sha> [--repo <owner/name>] [--timeout <seconds>]
                                [--interval <seconds>]
  --sha       the commit of develop that the app was built from, in full
  --repo      the product's repo (default: this folder's)
  --timeout   how long to wait, in seconds (default 5400, 90 minutes). A commit that has
              no run at all after 10 minutes isn't ready then
Prints {"kind":"run","url":…,"sha":…,"ready":true|false,"detail":…,"flows":[…]}, and when it isn't
ready, perhaps "cause": flows (only the app's flows failed), machine (GitHub had none, also after
running the jobs again), moved (develop has a newer commit)
exit codes: 0 ready, 1 not ready, 2 bad usage, 4 GitHub can't be read`;

/**
 * @typedef {object} Flow
 * @property {string} platform
 * @property {string} name
 * @property {boolean} ok
 * @property {string[]} screens
 * @property {number} errors  uncaught errors the app logged; Verify judges them
 */
/**
 * @typedef {object} Preview
 * @property {'run'} kind
 * @property {string} url
 * @property {string} sha
 * @property {boolean} ready
 * @property {string} detail
 * @property {Flow[]} flows
 * @property {Cause} [cause]
 */
/** @typedef {'flows' | 'machine' | 'moved'} Cause why it isn't ready, where that decides what's next */

/** @param {any} f @param {string} platform @returns {f is Flow} */
const isFlow = (f, platform) =>
  f !== null &&
  typeof f === 'object' &&
  f.platform === platform &&
  typeof f.name === 'string' &&
  f.name !== '' &&
  typeof f.ok === 'boolean' &&
  Array.isArray(f.screens) &&
  f.screens.every((/** @type {unknown} */ s) => typeof s === 'string') &&
  Number.isInteger(f.errors) &&
  f.errors >= 0;

/**
 * What one platform's job log says: its flows, and why they don't show that the app works.
 * @param {string} log
 * @param {string} platform
 * @param {string} sha
 * @returns {{ flows: Flow[], problems: string[], onlyFlows?: boolean }} onlyFlows: a flow failed, and nothing else is wrong
 */
export function readJobLog(log, platform, sha) {
  // Each line of a job's log starts with its time.
  const lines = [...log.matchAll(/^(?:\uFEFF?\S+Z )?factory:preview (.*?)\r?$/gm)].map((m) => m[1]);
  if (lines.length !== 1) {
    const count = lines.length ? `${lines.length} results, not one` : 'no result';
    return { flows: [], problems: [`${platform}: its log has ${count}`] };
  }
  let report;
  try {
    report = JSON.parse(lines[0]);
  } catch {
    report = null;
  }
  if (
    report?.platform !== platform ||
    typeof report.sha !== 'string' ||
    !Array.isArray(report.flows) ||
    !report.flows.every((/** @type {unknown} */ f) => isFlow(f, platform))
  )
    return { flows: [], problems: [`${platform}: the result in its log isn't valid`] };
  /** @type {Flow[]} */
  const flows = report.flows;
  const problems = flows.filter((f) => !f.ok).map((f) => `${platform}: the flow ${f.name} failed`);
  const failed = problems.length;
  if (!flows.length) problems.push(`${platform}: no flow ran`);
  if (report.sha !== sha)
    problems.push(
      report.sha
        ? `${platform}: the app that ran was ${String(report.sha).slice(0, 7)}, not this commit`
        : `${platform}: the app didn't say which commit it is`,
    );
  // An app that crashes as it starts can't say which commit it is. That's the app's fault too.
  const onlyFlows = failed > 0 && (!report.sha || report.sha === sha);
  return { flows, problems, ...(onlyFlows && { onlyFlows }) };
}

/**
 * The stores the product is for, by its settings at that commit.
 * @param {string} repo @param {string} sha
 */
function storesAt(repo, sha) {
  const { content } = ghJson(['api', `repos/${repo}/contents/${PRODUCT_FILE}?ref=${sha}`]);
  const { mobile } = parseProduct(Buffer.from(String(content), 'base64').toString('utf8'));
  if (!mobile) throw new ProductError(`${PRODUCT_FILE} has no mobile settings`);
  return mobile.stores;
}

/** The newest preview run for a commit. @param {string} repo @param {string} sha */
function newestRun(repo, sha) {
  const query = `head_sha=${sha}&branch=develop&event=push&per_page=100`;
  const { workflow_runs: runs } = ghJson([
    'api',
    `repos/${repo}/actions/workflows/${WORKFLOW}/runs?${query}`,
  ]);
  if (!Array.isArray(runs)) throw new GitHubUnavailableError("GitHub didn't list the runs");
  return runs.filter((r) => r.head_sha === sha).sort((a, b) => b.run_number - a.run_number)[0];
}

/**
 * Why GitHub never started a job, in its own words. Null for one that did start, or passed.
 * @param {string} repo @param {any} job
 */
function neverStarted(repo, job) {
  if (['success', 'skipped'].includes(job.conclusion)) return null;
  if (!Array.isArray(job.steps) || job.steps.length) return null;
  const notes = ghJson(['api', `repos/${repo}/check-runs/${job.id}/annotations`]);
  const said = (Array.isArray(notes) ? notes : [])
    .map((/** @type {any} */ note) => String(note?.message ?? '').trim())
    .filter(Boolean);
  const machine = said.some((message) => NO_MACHINE.test(message));
  const why = machine ? 'GitHub had no machine free' : (said[0] ?? '').slice(0, 300);
  return { machine, why };
}

/** Whether develop has a commit after this one, or null when it can't be told. @param {string} repo @param {string} sha */
function moved(repo, sha) {
  try {
    const head = ghJson(['api', `repos/${repo}/git/ref/heads/develop`]).object?.sha;
    return typeof head === 'string' ? head !== sha : null;
  } catch (err) {
    if (REFUSED.test(String(err)) || err instanceof NotReadableHereError) return null;
    throw err;
  }
}

/**
 * What a finished run shows.
 * @param {string} repo @param {string} sha @param {any} run
 * @returns {{ ready: boolean, detail: string, flows: Flow[], cause?: Cause }}
 */
function judge(repo, sha, run) {
  const stores = storesAt(repo, sha);
  const { jobs } = ghJson([
    'api',
    `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  ]);
  if (!Array.isArray(jobs)) throw new GitHubUnavailableError("GitHub didn't list the run's jobs");
  /** @type {Flow[]} */
  const flows = [];
  /** @type {string[]} */
  const problems = [];
  let machine = 0;
  let onlyFlows = 0;
  for (const store of stores) {
    // The job that runs the app has its platform's name.
    const mine = jobs.filter((j) => j.name === store);
    const build = jobs.find((j) => j.name === `build-${store}`);
    const stopped =
      (build && neverStarted(repo, build)) ?? (mine.length === 1 && neverStarted(repo, mine[0]));
    if (stopped && (stopped.machine || stopped.why)) {
      problems.push(`${store}: its job never started: ${stopped.why}`);
      if (stopped.machine) machine += 1;
      continue;
    }
    if (build && !['success', 'skipped'].includes(build.conclusion)) {
      problems.push(`${store}: the build ended as ${build.conclusion}`);
      continue;
    }
    if (mine.length !== 1 || mine[0].conclusion === 'skipped') {
      problems.push(`${store}: the app was never run`);
      continue;
    }
    const [job] = mine;
    if (job.conclusion === 'cancelled') {
      problems.push(`${store}: its job was cancelled`);
      continue;
    }
    const said = readJobLog(
      ghRun(['api', `repos/${repo}/actions/jobs/${job.id}/logs`]),
      store,
      sha,
    );
    flows.push(...said.flows);
    problems.push(...said.problems);
    if (said.onlyFlows) onlyFlows += said.problems.length;
    if (job.conclusion !== 'success' && !said.problems.length)
      problems.push(`${store}: its job ended as ${job.conclusion}`);
  }
  if (run.conclusion !== 'success' && !problems.length)
    problems.push(`the run ended as ${run.conclusion}`);
  /** @type {Cause | undefined} */
  const cause = !problems.length
    ? undefined
    : machine === problems.length
      ? 'machine'
      : // The flow that failed needs a fix first, whatever another phone would show.
        onlyFlows + machine === problems.length
        ? 'flows'
        : undefined;
  return {
    ...(cause && { cause }),
    ready: !problems.length,
    detail: problems.length
      ? problems.join('; ')
      : `${flows.length} flow${flows.length === 1 ? '' : 's'} passed on ${stores.join(' and ')}`,
    flows,
  };
}

/**
 * Waits for the preview of a commit. Throws GitHubUnavailableError when GitHub can't be read.
 * @param {{ repo: string, sha: string, timeout: number, interval: number }} options in seconds
 * @returns {Promise<Preview>}
 */
export async function preview({ repo, sha, timeout, interval }) {
  const started = Date.now();
  const waited = () => (Date.now() - started) / 1000;
  let url = '';
  let failures = 0;
  /** The attempts of the run that this had GitHub start again. @type {Set<string>} */
  const again = new Set();
  /** @param {{ ready: boolean, detail: string, flows?: Flow[], cause?: Cause }} answer @returns {Preview} */
  const answer = ({ ready, detail, flows = [], cause }) => ({
    kind: 'run',
    url,
    sha,
    ready,
    detail,
    flows,
    ...(cause && { cause }),
  });
  /**
   * The answer for a finished run, or null when its jobs were started again.
   * @param {any} run
   */
  const settle = (run) => {
    const attempt = `${run.id}/${run.run_attempt ?? 1}`;
    // GitHub takes a moment to show that the jobs were started again.
    if (again.has(attempt)) return null;
    const found = judge(repo, sha, run);
    if (found.ready) return answer(found);
    const newer = moved(repo, sha);
    if (newer) return answer({ ...found, cause: 'moved', detail: 'develop has a newer commit' });
    // Not without knowing that: starting an old commit's jobs again stops the run of a newer one.
    if (found.cause !== 'machine' || newer === null || waited() >= timeout) return answer(found);
    if (again.size >= MACHINE_RETRIES) {
      const detail = `${found.detail} (after ${again.size} more tries)`;
      return answer({ ...found, detail });
    }
    try {
      ghRun(['api', '-X', 'POST', `repos/${repo}/actions/runs/${run.id}/rerun-failed-jobs`]);
    } catch (err) {
      if (!REFUSED.test(String(err)) && !(err instanceof NotReadableHereError)) throw err;
      const { message } = /** @type {Error} */ (err);
      return answer({
        ...found,
        cause: undefined,
        detail: `${found.detail}, and this session may not start its failed jobs again (${message})`,
      });
    }
    again.add(attempt);
    process.stderr.write(`preview-mobile: ${found.detail}: started its failed jobs again\n`);
    return null;
  };
  for (;;) {
    let state;
    try {
      const run = newestRun(repo, sha);
      if (run) {
        url = run.html_url;
        const settled = run.status === 'completed' ? settle(run) : null;
        if (settled) return settled;
      }
      const status = run?.status === 'completed' ? 'queued' : String(run?.status);
      state = run ? `the run is ${status.replaceAll('_', ' ')}` : 'no run yet';
      failures = 0;
      if (!run && waited() >= Math.min(timeout, NO_RUN_SECONDS))
        return answer({
          ready: false,
          detail: `${WORKFLOW} has no run for this commit on develop`,
        });
    } catch (err) {
      if (err instanceof ProductError) return answer({ ready: false, detail: err.message });
      const lasting =
        !(err instanceof GitHubUnavailableError) || err instanceof NotReadableHereError;
      // A job whose machine was lost can have no log at all, and GitHub drops old ones.
      if (/HTTP 404/.test(String(err)) && url && failures + 1 >= RETRIES)
        return answer({ ready: false, detail: "GitHub doesn't have the run's log" });
      if (lasting || ++failures >= RETRIES || waited() >= timeout) throw err;
      state = err.message;
    }
    if (waited() >= timeout)
      return answer({
        ready: false,
        detail: `gave up after ${Math.round(timeout / 60)} min: ${state}`,
      });
    process.stderr.write(`preview-mobile: ${state}\n`);
    await sleep(Math.min(interval, Math.max(0, timeout - waited())) * 1000);
  }
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        sha: { type: 'string', default: '' },
        repo: { type: 'string' },
        timeout: { type: 'string', default: '5400' },
        interval: { type: 'string', default: '30' },
      },
    }));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n${USAGE}\n`);
    return 2;
  }
  const { sha } = values;
  const timeout = Number(values.timeout);
  const interval = Number(values.interval);
  if (
    !/^[0-9a-f]{40}$/.test(sha) ||
    (values.repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(values.repo)) ||
    !(timeout >= 0) ||
    !(interval > 0)
  ) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    const repo = values.repo ?? ghJson(['repo', 'view', '--json', 'nameWithOwner']).nameWithOwner;
    const result = await preview({ repo, sha, timeout, interval });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.ready ? 0 : 1;
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    process.stderr.write(`preview-mobile: ${err.message}\n`);
    return 4;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await main(process.argv.slice(2));

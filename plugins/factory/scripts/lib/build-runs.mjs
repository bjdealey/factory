// @ts-check
// Build's runs, recorded as comments on the spec PR (spec R5.4): what Build has spent then
// survives a lost session. ledger.mjs writes a run's comment when it starts and edits it when it
// ends; `ledger rebuild` and build-plan.mjs read them. Each holds factory:reply, so nothing wakes
// for it.
import { ghJson, ghRun } from './gh.mjs';
import { UsageError } from './ledger-core.mjs';

/** @typedef {import('./ledger-core.mjs').Run} Run */
/**
 * @typedef {object} BuildRun
 * @property {string} id  build-<n>
 * @property {number[]} issues  what the run was given
 * @property {number} limit  the most agent calls it could use
 * @property {number | null} used  null until it ends
 */
/** @typedef {BuildRun & { comment: number, startedAt: string, endedAt: string | null }} RecordedRun */

const MARKER = /^<!-- factory:build-run (.*) -->\s*$/m;
/** People with write access, as in wait-pr.mjs: anyone can comment on a public repo. */
const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const PAGE = 100;

const whole = (/** @type {unknown} */ n, least = 1) =>
  Number.isSafeInteger(n) && Number(n) >= least;
/** The n of build-<n>. @param {string} id */
export const runNumber = (id) => Number(/^build-([1-9]\d*)$/.exec(id)?.[1] ?? 0);

/** @param {BuildRun} run */
export function runComment({ id, issues, limit, used }) {
  const of = `${issues.length} issue${issues.length === 1 ? '' : 's'}, at most ${limit} agent calls`;
  const now = used === null ? 'It has started.' : `It ended after ${used} agent calls.`;
  return `**Factory:** Build run \`${id}\`, ${of}. ${now}

<!-- factory:reply -->
<!-- factory:build-run ${JSON.stringify({ id, issues, limit, used })} -->
`;
}

/**
 * The runs in a PR's comments, as GitHub's REST API gives them, oldest first.
 * @param {{ id: number, body: string | null, author_association: string, created_at: string, updated_at: string, html_url: string }[]} comments
 * @returns {RecordedRun[]}
 */
export function parseRuns(comments) {
  /** @type {Map<string, { run: RecordedRun, url: string }>} */
  const runs = new Map();
  for (const comment of comments) {
    const text = MARKER.exec(comment.body ?? '')?.[1];
    if (text === undefined || !TRUSTED.has(comment.author_association)) continue;
    const { html_url: url, created_at: startedAt } = comment;
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      // Reported below, with the comment's address.
    }
    const { id, issues, limit, used } = value ?? {};
    const good =
      typeof id === 'string' &&
      runNumber(id) &&
      Array.isArray(issues) &&
      issues.every((n) => whole(n)) &&
      whole(limit) &&
      (used === null || whole(used, 0));
    if (!good) {
      throw new UsageError(
        `the Build run recorded in ${url} can't be read, so what Build has used isn't known. If someone edited that comment, put it back`,
      );
    }
    const same = runs.get(id);
    if (same) {
      throw new UsageError(
        `two comments record Build run ${id}: ${same.url} and ${url}. Delete the one that's wrong`,
      );
    }
    const endedAt = used === null ? null : comment.updated_at;
    const run = { id, issues, limit, used, comment: comment.id, startedAt, endedAt };
    runs.set(id, { run, url });
  }
  return [...runs.values()].map(({ run }) => run).sort((a, b) => runNumber(a.id) - runNumber(b.id));
}

/**
 * Every comment on a PR. `gh` is ghJson or a stand-in.
 * @param {(args: string[]) => any} gh @param {string} repo @param {number} pr
 */
export function readComments(gh, repo, pr) {
  const comments = [];
  for (let page = 1; ; page += 1) {
    const some = gh(['api', `repos/${repo}/issues/${pr}/comments?per_page=${PAGE}&page=${page}`]);
    comments.push(...some);
    if (some.length < PAGE) return comments;
  }
}

/** @param {string} repo @param {number} pr @param {string} [cwd] */
export const readRuns = (repo, pr, cwd) =>
  parseRuns(readComments((args) => ghJson(args, { cwd }), repo, pr));

/**
 * The highest number any Build run has, in this cycle or an earlier one: the ledger keeps only its
 * newest runs, and two runs with one id could never be told apart again.
 * @param {string} repo @param {number} pr this cycle's spec PR @param {string} [cwd]
 */
export function lastBuildRun(repo, pr, cwd) {
  /** @type {{ number: number }[]} */
  const merged = ghJson(
    [
      'pr',
      'list',
      '--repo',
      repo,
      '--label',
      'factory:spec',
      '--state',
      'merged',
      '--limit',
      '100',
      '--json',
      'number',
    ],
    { cwd },
  );
  const prs = [...new Set([pr, ...merged.map(({ number }) => number)])];
  return Math.max(0, ...prs.flatMap((n) => readRuns(repo, n, cwd).map((r) => runNumber(r.id))));
}

/**
 * Creates a run's comment, and reads it back: one that doesn't count would spend unseen. Throws
 * when it can't be used. Returns how to take the run back if it doesn't start after all.
 * @param {string} repo @param {number} pr @param {BuildRun} run @param {string} [cwd]
 */
export function recordStart(repo, pr, run, cwd) {
  const url = ghRun(['pr', 'comment', String(pr), '--repo', repo, '--body-file', '-'], {
    ...{ cwd, input: runComment(run) },
  }).trim();
  const id = /#issuecomment-(\d+)$/.exec(url)?.[1];
  const withdraw = () => {
    if (!id) return;
    const body = `**Factory:** a Build run didn't start, so it used nothing.\n\n<!-- factory:reply -->\n`;
    editComment(repo, id, body, cwd);
  };
  try {
    if (!readRuns(repo, pr, cwd).some((r) => r.id === run.id && String(r.comment) === id)) {
      throw new UsageError(
        `Build's comment on PR #${pr} doesn't count as one by someone with write access: ${url}`,
      );
    }
  } catch (err) {
    withdraw();
    if (!(err instanceof UsageError)) throw err;
    throw new UsageError(
      `this run didn't start, and its comment was taken back, so another try may work. ${err.message}`,
    );
  }
  return withdraw;
}

/** @param {string} repo @param {string | number} id @param {string} body @param {string} [cwd] */
function editComment(repo, id, body, cwd) {
  ghRun(['api', '-X', 'PATCH', `repos/${repo}/issues/comments/${id}`, '--input', '-'], {
    ...{ cwd, input: JSON.stringify({ body }) },
  });
}

/** Records a run's end in its own comment. @param {string} repo @param {RecordedRun} run @param {number} used @param {string} [cwd] */
export function recordEnd(repo, run, used, cwd) {
  editComment(repo, run.comment, runComment({ ...run, used }), cwd);
}

/**
 * The ledger's runs with Build's from the comments. GitHub has the last word on a run it knows
 * about, except how one ended, which only the ledger says.
 * @param {Run[]} runs @param {RecordedRun[]} recorded
 * @returns {Run[]}
 */
export function mergeRuns(runs, recorded) {
  if (!recorded.length) return runs;
  const merged = recorded.map(({ id, used, startedAt, endedAt }, i) => {
    const known = runs.find((run) => run.id === id);
    const next = recorded[i + 1];
    if (known && known.status !== 'running') {
      return { ...known, agentCalls: used ?? known.agentCalls };
    }
    return {
      ...{ id, workflow: 'build', startedAt: known?.startedAt ?? startedAt },
      endedAt: endedAt ?? next?.startedAt ?? null,
      status: used !== null ? 'ok' : next ? 'interrupted' : 'running',
      agentCalls: used ?? 0,
      note: used === null && next ? `no end was recorded: ${next.id} started after it` : '',
    };
  });
  const ids = new Set(recorded.map((run) => run.id));
  return [...runs.filter((run) => !ids.has(run.id)), ...merged].sort((a, b) =>
    a.startedAt.localeCompare(b.startedAt),
  );
}

/**
 * What a run is charged. One that recorded its end: what it used. One that was cut off: 1.5
 * times the estimate of the issues it finished, plus the plain estimate of each it left with an
 * open PR, and never more than its limit. An issue a later run was given again wasn't finished.
 * @param {RecordedRun} run
 * @param {RecordedRun[]} later  the runs after it, in order
 * @param {Map<number, { estimate: number, done: boolean, prOpenedAt: string | null }>} issues
 *   what's known of each issue now; one that isn't here costs nothing
 * @returns {{ calls: number, exact: boolean }}
 */
export function chargeFor(run, later, issues) {
  if (run.used !== null) return { calls: run.used, exact: true };
  const [next] = later;
  let calls = 0;
  for (const number of run.issues) {
    const issue = issues.get(number);
    if (!issue) continue;
    const { estimate, done, prOpenedAt } = issue;
    const hadPr = prOpenedAt !== null && (!next || prOpenedAt < next.startedAt);
    if (done && !later.some((other) => other.issues.includes(number))) calls += 1.5 * estimate;
    else if (hadPr) calls += estimate;
  }
  return { calls: Math.min(run.limit, Math.ceil(calls)), exact: false };
}

/**
 * What all of a cycle's runs used.
 * @param {RecordedRun[]} runs in order @param {Parameters<typeof chargeFor>[2]} issues
 */
export function usedByRuns(runs, issues) {
  const charges = runs.map((run, i) => chargeFor(run, runs.slice(i + 1), issues));
  return {
    used: charges.reduce((sum, { calls }) => sum + calls, 0),
    exact: charges.every(({ exact }) => exact),
  };
}

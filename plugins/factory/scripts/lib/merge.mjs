// @ts-check
// The one way the factory's scripts merge a pull request (docs/adr/0004-merge-script.md):
// into develop, never anywhere else, and only the commit that was checked. merge-pr.mjs and
// merge-bump.mjs use it. It uses REST on every machine, so it behaves the same in a cloud session.
import { checksAt } from './gh-rest.mjs';
import { GitHubUnavailableError, NotReadableHereError, ghJson, ghRun } from './gh.mjs';
import { redactRailwayUrls } from './public-text.mjs';
import { sleepSync } from './sleep.mjs';

/** The merge was asked for, and GitHub can't be read to see whether it happened. */
export class MergeUnknownError extends GitHubUnavailableError {}

/** GitHub read everything and said no to the merge. */
export class MergeRefusedError extends GitHubUnavailableError {}

/** The long-lived branches: never deleted, so never merged from. */
const KEEP = new Set(['main', 'develop']);
/** How long GitHub gets to work out whether a PR can merge. */
const MERGEABLE_WAIT_MS = 60_000;
const POLL_MS = () => Number(process.env.FACTORY_MERGE_POLL_MS ?? 3000);

/**
 * @typedef {{ merged: true, sha: string, branchDeleted: boolean }} Merged
 * @typedef {{ merged: false, reason: string }} Refused
 */

/** @param {string} path @returns {any} */
const get = (path) => ghJson(['api', path]);

/**
 * Why this pull request may not merge into develop, going by the PR alone; '' if it may. Pure.
 * @param {any} pull  as REST gives it
 * @returns {string}
 */
export function refusal(pull) {
  const { base, head } = pull;
  if (base.ref !== 'develop') {
    const whose = base.ref === 'main' ? '. Only the owner merges into main' : '';
    return `it targets ${base.ref}, and this merges only into develop${whose}`;
  }
  if (pull.state !== 'open') return 'it is closed';
  if (!head.repo || head.repo.full_name !== base.repo.full_name) return 'it comes from a fork';
  if (KEEP.has(head.ref)) return `its branch is ${head.ref}, which a merge would delete`;
  if (pull.draft) return "it's a draft";
  if (pull.mergeable === false) return 'it conflicts with develop';
  return '';
}

/** @typedef {{ name: string, state: string, link: string }} Check */

/**
 * Where a commit's checks stand. `ci` must have passed, and nothing may have failed or still be
 * running. Skipped and neutral checks pass, and a state that nobody knows is a failure. Pure.
 * @param {Check[]} checks
 * @returns {{ state: 'passed' | 'failed' | 'running' | 'missing', reason: string }} missing: `ci` hasn't passed
 */
export function judgeChecks(checks) {
  const pass = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
  const running = new Set(['QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED', 'PENDING']);
  const name = (/** @type {typeof checks} */ list) =>
    list.map((c) => (c.link ? `${c.name} (${c.link})` : c.name)).join(', ');
  const failed = checks.filter((c) => !pass.has(c.state) && !running.has(c.state));
  if (failed.length) return { state: 'failed', reason: `its checks failed: ${name(failed)}` };
  const unfinished = checks.filter((c) => running.has(c.state));
  if (unfinished.length)
    return { state: 'running', reason: `its checks haven't finished: ${name(unfinished)}` };
  if (!checks.some((c) => c.name === 'ci' && c.state === 'SUCCESS')) {
    return { state: 'missing', reason: "the check `ci` hasn't passed on it" };
  }
  return { state: 'passed', reason: '' };
}

/** Why a commit's checks don't allow a merge; '' if they do. @param {Check[]} checks */
export const checksRefusal = (checks) => judgeChecks(checks).reason;

/**
 * Squash-merges a PR into develop if nothing speaks against it, and deletes its branch.
 * Throws GitHubUnavailableError when GitHub can't be read or refuses the merge, and then nothing
 * was merged. The one exception is MergeUnknownError.
 * @param {object} options
 * @param {string} options.repo  owner/name
 * @param {number} options.pr
 * @param {string} options.subject  the squash commit's first line
 * @param {(pull: any) => string} options.inspect  why the PR's content may not merge, or ''
 * @returns {Merged | Refused}
 */
export function mergeIntoDevelop({ repo, pr, subject, inspect }) {
  const base = `repos/${repo}`;
  const path = `${base}/pulls/${pr}`;
  /** @param {string} reason @returns {Refused} */
  const refuse = (reason) => ({ merged: false, reason });
  /** @param {any} pull @returns {Merged | Refused} */
  const alreadyMerged = (pull) =>
    pull.base.ref === 'develop'
      ? { merged: true, sha: pull.merge_commit_sha, branchDeleted: deleteBranch(repo, pull) }
      : refuse(`it was merged into ${pull.base.ref}, not develop`);

  const pull = settled(path);
  if (pull.merged) return alreadyMerged(pull);
  const reason =
    refusal(pull) ||
    inspect(pull) ||
    checksRefusal(checksAt(get, base, pull.head.sha, { every: true }));
  if (reason) return refuse(reason);

  // The checks took time. What merges must still be what was checked.
  const now = settled(path);
  if (now.merged) return alreadyMerged(now);
  const changed =
    refusal(now) ||
    (now.head.sha === pull.head.sha ? '' : 'it got new commits while being checked');
  if (changed) return refuse(changed);

  let failure = '';
  let refused = false;
  try {
    ghRun(['api', '-X', 'PUT', `${path}/merge`, '--input', '-'], {
      input: JSON.stringify({
        merge_method: 'squash',
        sha: pull.head.sha, // GitHub refuses if the branch has moved
        commit_title: redactRailwayUrls(subject),
      }),
    });
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    failure = err.message;
    refused = err instanceof NotReadableHereError || /HTTP 4\d\d/.test(failure);
  }
  // An answer can get lost after the merge happened, so only the PR itself says how it went.
  const after = confirm(path, refused ? 1 : 4);
  if (after.merged) return alreadyMerged(after);
  if (refused) throw new MergeRefusedError(failure);
  // After a timeout or a server error, GitHub may still finish it.
  const why = failure || 'GitHub accepted it';
  throw new MergeUnknownError(`the merge was asked for, but the PR isn't shown as merged: ${why}`);
}

/** The PR, once GitHub knows whether it can merge. @param {string} path */
function settled(path) {
  const until = Date.now() + MERGEABLE_WAIT_MS;
  for (;;) {
    const pull = get(path);
    if (pull.mergeable !== null || refusal(pull)) return pull;
    if (Date.now() >= until) {
      throw new GitHubUnavailableError("GitHub hasn't worked out whether the PR can merge");
    }
    sleepSync(POLL_MS());
  }
}

/** @param {string} path @param {number} reads  how often to look for the merge */
function confirm(path, reads) {
  try {
    for (let read = 1; ; read += 1) {
      const pull = get(path);
      if (pull.merged || read === reads) return pull;
      sleepSync(POLL_MS());
    }
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    throw new MergeUnknownError(
      `the merge was asked for, but the PR can't be read to see whether it happened: ${err.message}`,
    );
  }
}

/**
 * Deletes a merged PR's branch, unless it has commits the PR didn't or another open PR uses it. A cloud session may not
 * delete branches, so this never fails a merge.
 * @param {string} repo @param {any} pull
 * @returns {boolean} whether the branch is gone
 */
function deleteBranch(repo, { base, head }) {
  if (KEEP.has(head.ref) || head.repo?.full_name !== base.repo.full_name) return false;
  const ref = `heads/${head.ref.split('/').map(encodeURIComponent).join('/')}`;
  try {
    if (get(`repos/${repo}/git/ref/${ref}`).object.sha !== head.sha) return false;
    const from = new URLSearchParams({ state: 'open', head: `${repo.split('/')[0]}:${head.ref}` });
    const others = get(`repos/${repo}/pulls?${from}`);
    if (others.some((/** @type {any} */ p) => p.head.ref === head.ref)) return false;
    ghRun(['api', '-X', 'DELETE', `repos/${repo}/git/refs/${ref}`]);
    return true;
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    return /HTTP 404/.test(err.message);
  }
}

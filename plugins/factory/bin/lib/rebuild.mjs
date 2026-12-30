// @ts-check
// Rebuilds the ledger from GitHub (SPEC-foundation, "GitHub is the durable truth"). Fetching is
// separate from deriving, so the rules below are pure and tested against recorded gh output.

import { mergeRuns, parseRuns, readComments } from './build-runs.mjs';
import { ApprovalError } from './cycle.mjs';
import { MAX_RUNS, UsageError } from './ledger-core.mjs';

/** @typedef {import('./ledger-core.mjs').Ledger} Ledger */
/** @typedef {import('./ledger-core.mjs').Stage} Stage */
/** @typedef {import('./ledger-core.mjs').Gate} Gate */
/** @typedef {{ number: number, state: 'OPEN' | 'CLOSED' | 'MERGED', createdAt: string, mergedAt: string | null, isDraft?: boolean, baseRefName?: string }} GhPr */
/** @typedef {{ number: number, state: 'OPEN' | 'CLOSED', labels: { name: string }[], closedByPullRequestsReferences?: { number: number }[] }} GhIssue */
/** @typedef {{ tagName: string, isLatest: boolean, isDraft: boolean, publishedAt: string | null }} GhRelease */
/**
 * @typedef {{
 *   repo: { nameWithOwner: string, name: string },
 *   specPrs: GhPr[], releasePrs: GhPr[], issues: GhIssue[], releases: GhRelease[],
 *   specComments?: { pr: number, comments: Parameters<typeof parseRuns>[0] }[],
 *   approved?: number[] | 'unusable' | null
 * }} GitHubState
 */

/** A release that release.yml published. Another tag, or a prerelease, says nothing about Gate 2. */
export const SHIPPED_TAG = /^v\d+\.\d+\.\d+$/;
const RELEASE_TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/**
 * The only GitHub calls rebuild makes. All are reads.
 * @param {(args: string[]) => any} gh
 * @param {(pr: number, repo: string) => { issues: number[] } | null} approvalOf readApproval
 * @returns {GitHubState}
 */
export function fetchGitHubState(gh, approvalOf) {
  // Only a merge into main passes a gate: Claude may merge into develop.
  const prs = (/** @type {string} */ label) =>
    gh([
      'pr',
      'list',
      '--state',
      'all',
      '--label',
      label,
      '--limit',
      '100',
      '--json',
      'number,state,createdAt,mergedAt,isDraft,baseRefName',
    ]).filter((/** @type {GhPr} */ pr) => pr.baseRefName === 'main');
  const repo = gh(['repo', 'view', '--json', 'nameWithOwner,name']);
  /** @type {GhPr[]} */
  const specPrs = prs('factory:spec');
  /** @type {GhIssue[]} */
  const issues = gh([
    'issue',
    'list',
    '--state',
    'all',
    '--label',
    'factory:task',
    '--limit',
    '1000',
    '--json',
    'number,state,labels,closedByPullRequestsReferences',
  ]);
  /** @type {GhPr[]} */
  const releasePrs = prs('factory:release');
  const spec = latest(specPrs);
  // Which issues the spec PR approved matters only until Build has them all. With none planned and
  // none under way, it may have merged before its issues were made.
  const states = issues.map((issue) => toIssue(issue, null).state);
  const undecided =
    states.includes('planned') || !states.some((s) => ['ready', 'in-progress'].includes(s));
  /** @type {GitHubState['approved']} */
  let approved = null;
  if (spec?.state === 'MERGED' && undecided && !releaseOf(spec, releasePrs)) {
    try {
      approved = approvalOf(spec.number, repo.nameWithOwner)?.issues ?? null;
    } catch (err) {
      if (!(err instanceof ApprovalError)) throw err;
      approved = 'unusable';
    }
  }
  return {
    repo,
    specPrs,
    // Build's runs are recorded there, once it's merged. Earlier cycles' too, so that no run id
    // is used twice.
    specComments: specPrs
      .filter((pr) => pr.state === 'MERGED')
      .map((pr) => ({
        pr: pr.number,
        comments: readComments(gh, repo.nameWithOwner, pr.number),
      })),
    approved,
    releasePrs,
    issues,
    releases: gh([
      'release',
      'list',
      '--limit',
      '50',
      '--json',
      'tagName,isLatest,isDraft,publishedAt',
    ]),
  };
}

/**
 * Derives a ledger from GitHub. From the previous ledger (if any) it keeps only what GitHub
 * can't know: the product name, platforms, runs other than Build's, attempt counts, a block, and `operate`.
 * @param {GitHubState} github
 * @param {Ledger | null} previous
 * @param {{ platforms?: string[], now: string }} options
 * @returns {Ledger}
 */
export function rebuildLedger(github, previous, { platforms, now }) {
  const chosenPlatforms = previous?.platforms ?? platforms;
  if (!chosenPlatforms || chosenPlatforms.length === 0) {
    throw new UsageError(
      'no previous ledger and no apps/ folders to read the platforms from; pass --platforms, e.g. --platforms web,api',
    );
  }
  const spec = latest(github.specPrs);
  const release = releaseOf(spec, github.releasePrs);
  const comments = github.specComments ?? [];
  const issues = github.issues
    .map((issue) => toIssue(issue, previous))
    .sort((a, b) => a.number - b.number);

  /** @type {{ gate1?: Gate, gate2?: Gate }} */
  const gates = {};
  // A draft spec PR is still being written, so Gate 1 isn't reached.
  if (spec && !(spec.state === 'OPEN' && spec.isDraft)) gates.gate1 = toGate(spec);
  if (release) gates.gate2 = toGate(release);

  const built = comments.some(
    ({ pr, comments: said }) => pr === spec?.number && parseRuns(said).length,
  );
  const { approved = null, releases } = github;
  let stage = deriveStage(spec, release, issues, { built, approved, releases });
  const previousStage = previous?.blocked?.resumeStage ?? previous?.stage;
  if (stage === 'released' && previousStage === 'operate') stage = 'operate';

  /** @type {Ledger} */
  const ledger = {
    schemaVersion: 1,
    product: previous?.product ?? toProductName(github.repo.name),
    repo: github.repo.nameWithOwner,
    platforms: chosenPlatforms,
    stage,
    gates,
    issues,
    release: latestRelease(github.releases),
    runs: mergeRuns(previous?.runs ?? [], parseRuns(comments.flatMap((of) => of.comments))).slice(
      -MAX_RUNS,
    ),
    blocked: null,
    updatedAt: now,
  };
  if (previous?.blocked && !putRight(previous.blocked, stage, github.releases)) {
    ledger.blocked = { ...previous.blocked, resumeStage: stage };
    ledger.stage = 'blocked';
  }
  return ledger;
}

/**
 * Whether a block on a failed release is over. From gate2, being released says so: a release has
 * been published since the release PR merged. A support block, set at operate, stays.
 * @param {NonNullable<Ledger['blocked']>} blocked @param {Stage} stage @param {GhRelease[]} releases
 */
const putRight = (blocked, stage, releases) =>
  ['released', 'operate'].includes(stage) &&
  (blocked.resumeStage === 'gate2' ||
    (blocked.resumeStage !== 'operate' && publishedSince(releases, blocked.since)));

/** @param {GhRelease[]} releases @param {string | null} since */
const publishedSince = (releases, since) =>
  releases.some(
    (r) =>
      !r.isDraft && SHIPPED_TAG.test(r.tagName) && since && r.publishedAt && r.publishedAt >= since,
  );

/**
 * Where the pipeline is, from the current spec PR, its cycle's release PR and the task issues.
 * At gate1 and gate2 the PR can already be merged: then its follow-up is what's left.
 * @param {GhPr | undefined} spec
 * @param {GhPr | undefined} release
 * @param {{ number: number, state: string }[]} issues
 * @param {{ built: boolean, approved: NonNullable<GitHubState['approved']> | null, releases: GhRelease[] }} more
 *   built: a Build run is recorded, so Gate 1's follow-up was done
 * @returns {Stage}
 */
function deriveStage(spec, release, issues, { built, approved, releases }) {
  if (!spec) return 'define';
  if (spec.state === 'OPEN') return 'gate1';
  if (release) return publishedSince(releases, release.mergedAt) ? 'released' : 'gate2';
  const planned = issues.filter((issue) => issue.state === 'planned');
  // On a product that was out already, the issues from before are done, and Gate 1's follow-up says
  // that a spec PR without an approval file needs another one.
  const wasOut = releases.some(
    (r) => r.publishedAt && spec.mergedAt && r.publishedAt < spec.mergedAt,
  );
  const toReady =
    approved === 'unusable' ||
    (approved
      ? planned.some((issue) => approved.includes(issue.number))
      : planned.length > 0 &&
        issues.every((issue) => issue.state === 'planned' || (wasOut && issue.state === 'done')));
  if (toReady && !built) return 'gate1';
  const unfinished = issues.some((issue) =>
    ['ready', 'in-progress', 'blocked'].includes(issue.state),
  );
  return unfinished ? 'build' : 'verify';
}

/**
 * The newest PR that is open or merged. A PR closed without merging is abandoned.
 * @param {GhPr[]} prs
 * @returns {GhPr | undefined}
 */
function latest(prs) {
  return prs
    .filter((pr) => pr.state !== 'CLOSED')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.number - a.number)[0];
}

/**
 * The cycle's release PR. One from before the spec PR merged is an earlier cycle's.
 * @param {GhPr | undefined} spec @param {GhPr[]} releasePrs
 */
const releaseOf = (spec, releasePrs) =>
  latest(releasePrs.filter((pr) => spec?.mergedAt && pr.createdAt >= spec.mergedAt));

/**
 * @param {GhPr} pr
 * @returns {Gate}
 */
function toGate(pr) {
  return pr.state === 'MERGED'
    ? { pr: pr.number, state: 'passed', at: pr.mergedAt }
    : { pr: pr.number, state: 'pending', at: pr.createdAt };
}

/**
 * @param {GhIssue} issue
 * @param {Ledger | null} previous
 */
function toIssue(issue, previous) {
  const labels = new Set(issue.labels.map((label) => label.name));
  let state = 'planned';
  // Closed comes first: a blocked issue the owner closes (dropped, say) often keeps its label (CP7).
  if (issue.state === 'CLOSED') state = 'done';
  else if (labels.has('factory:blocked')) state = 'blocked';
  else if (labels.has('factory:in-progress')) state = 'in-progress';
  else if (labels.has('factory:ready')) state = 'ready';
  const linked = (issue.closedByPullRequestsReferences ?? []).map((pr) => pr.number);
  const attempts = previous?.issues.find((old) => old.number === issue.number)?.attempts ?? 0;
  return {
    number: issue.number,
    state,
    pr: linked.length > 0 ? Math.max(...linked) : null,
    attempts,
  };
}

/**
 * @param {GhRelease[]} releases
 * @returns {{ version: string, tag: string } | null}
 */
function latestRelease(releases) {
  const published = releases.filter((r) => !r.isDraft && RELEASE_TAG.test(r.tagName));
  const chosen = published.find((r) => r.isLatest) ?? published[0];
  if (!chosen) return null;
  const match = /** @type {RegExpExecArray} */ (RELEASE_TAG.exec(chosen.tagName));
  return { version: match[1], tag: chosen.tagName };
}

/**
 * @param {string} repoName
 * @returns {string}
 */
function toProductName(repoName) {
  const slug = repoName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.slice(0, 63) || 'product';
}

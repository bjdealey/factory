// @ts-check
// Rebuilds the ledger from GitHub (SPEC-foundation, "GitHub is the durable truth"). Fetching is
// separate from deriving, so the rules below are pure and tested against recorded gh output.

import { mergeRuns, parseRuns, readComments } from './build-runs.mjs';
import { MAX_RUNS, UsageError } from './ledger-core.mjs';

/** @typedef {import('./ledger-core.mjs').Ledger} Ledger */
/** @typedef {import('./ledger-core.mjs').Stage} Stage */
/** @typedef {import('./ledger-core.mjs').Gate} Gate */
/** @typedef {{ number: number, state: 'OPEN' | 'CLOSED' | 'MERGED', createdAt: string, mergedAt: string | null }} GhPr */
/** @typedef {{ number: number, state: 'OPEN' | 'CLOSED', labels: { name: string }[], closedByPullRequestsReferences?: { number: number }[] }} GhIssue */
/** @typedef {{ tagName: string, isLatest: boolean, isDraft: boolean }} GhRelease */
/**
 * @typedef {{
 *   repo: { nameWithOwner: string, name: string },
 *   specPrs: GhPr[], releasePrs: GhPr[], issues: GhIssue[], releases: GhRelease[],
 *   specComments?: Parameters<typeof parseRuns>[0]
 * }} GitHubState
 */

const RELEASE_TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/**
 * The only GitHub calls rebuild makes. All are reads.
 * @param {(args: string[]) => any} gh
 * @returns {GitHubState}
 */
export function fetchGitHubState(gh) {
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
      'number,state,createdAt,mergedAt',
    ]);
  const repo = gh(['repo', 'view', '--json', 'nameWithOwner,name']);
  const specPrs = prs('factory:spec');
  const spec = latest(specPrs);
  return {
    repo,
    specPrs,
    // Build's runs are recorded there, once it's merged.
    specComments: spec?.state === 'MERGED' ? readComments(gh, repo.nameWithOwner, spec.number) : [],
    releasePrs: prs('factory:release'),
    issues: gh([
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
    ]),
    releases: gh(['release', 'list', '--limit', '50', '--json', 'tagName,isLatest,isDraft']),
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
  const release = latest(github.releasePrs);
  const issues = github.issues
    .map((issue) => toIssue(issue, previous))
    .sort((a, b) => a.number - b.number);

  /** @type {{ gate1?: Gate, gate2?: Gate }} */
  const gates = {};
  if (spec) gates.gate1 = toGate(spec);
  if (release) gates.gate2 = toGate(release);

  let stage = deriveStage(spec, release, issues);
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
    runs: mergeRuns(previous?.runs ?? [], parseRuns(github.specComments ?? [])).slice(-MAX_RUNS),
    blocked: null,
    updatedAt: now,
  };
  if (previous?.blocked) {
    ledger.blocked = { ...previous.blocked, resumeStage: stage };
    ledger.stage = 'blocked';
  }
  return ledger;
}

/**
 * Where the pipeline is, from the latest spec PR, the latest release PR and the task issues.
 * A release PR only counts if it was opened after the spec merged (same cycle).
 * @param {GhPr | undefined} spec
 * @param {GhPr | undefined} release
 * @param {{ state: string }[]} issues
 * @returns {Stage}
 */
function deriveStage(spec, release, issues) {
  if (!spec) return 'define';
  if (spec.state === 'OPEN') return 'gate1';
  const sameCycle = release && spec.mergedAt !== null && release.createdAt >= spec.mergedAt;
  if (sameCycle && release.state === 'OPEN') return 'gate2';
  if (sameCycle && release.state === 'MERGED') return 'released';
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

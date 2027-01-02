// @ts-check
// The constraint check of a pull request, with the tests that the owner approved it to remove
// (ADR 17). The reviewers' check and the merge both use it, so they can't disagree. The list comes
// from the merged spec PR, never from the PR's own branch, and whatever isn't certain allows nothing.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDiff } from './constraint-check.mjs';
import { ApprovalError, approvedRemovals, readApproval } from './cycle.mjs';
import { closedIssues } from './gh-rest.mjs';
import { GitHubUnavailableError, ghJson, ghRun } from './gh.mjs';
import { resolveFactoryDir } from './paths.mjs';

/** @typedef {import('./cycle.mjs').ApprovedRemoval} ApprovedRemoval */
/** @typedef {{ body: string | null, headRefName: string, isCrossRepository: boolean, url: string, baseRefName?: string, headRefOid?: string }} Pull */

/** The rules that an approval can lift. */
const REMOVES = new Set(['deleted-test', 'removed-assertion']);

/**
 * The one issue that a PR is for: the only one it closes, and the one in its branch's name.
 * @param {Pull} pull @param {string} repo owner/name
 * @returns {{ issue: number } | { why: string }}
 */
export function issueOf(pull, repo) {
  if (pull.isCrossRepository) return { why: 'the PR comes from a fork' };
  const closes = [...closedIssues(pull.body, repo)];
  if (closes.length !== 1) {
    const which = closes.length ? closes.map((n) => `#${n}`).join(' and ') : 'no issue';
    return { why: `the PR must close exactly one issue, and it closes ${which}` };
  }
  const branch = /^(?:feat|fix)\/([1-9]\d*)-\S/.exec(pull.headRefName)?.[1];
  if (branch !== String(closes[0]))
    return {
      why: `the PR closes #${closes[0]}, and its branch ${pull.headRefName} isn't named for that issue`,
    };
  return { issue: closes[0] };
}

/** This product's ledger. Throws ApprovalError when it can't be used. @param {string} [repo] the repo that it must be for */
export function ledgerOf(repo) {
  const path = join(resolveFactoryDir(), 'ledger.json');
  if (!existsSync(path)) throw new ApprovalError('there is no factory ledger here to find it with');
  let ledger;
  try {
    ledger = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new ApprovalError("the factory ledger can't be read. /factory:resume rebuilds it");
  }
  if (repo !== undefined && String(ledger?.repo).toLowerCase() !== repo.toLowerCase())
    throw new ApprovalError(`the factory ledger here isn't for ${repo}`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(ledger?.repo ?? ''))
    throw new ApprovalError("the factory ledger doesn't say which repo it's for");
  return ledger;
}

/** This cycle's spec PR, as Build and Gate 1 have it. @param {string} repo */
export function specPr(repo) {
  const pr = ledgerOf(repo).gates?.gate1?.pr;
  if (!Number.isSafeInteger(pr) || pr < 1)
    throw new ApprovalError('the factory ledger has no spec PR');
  return pr;
}

/** @param {Pull} pull */
const repoOf = (pull) => /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pull.url)?.[1] ?? '';

/**
 * The tests a PR may remove, and why there are none. Throws GitHubUnavailableError when GitHub can't
 * be read.
 * @param {Pull} pull
 * @returns {{ removals: ApprovedRemoval[], why: string }}
 */
export function removalsFor(pull) {
  const repo = repoOf(pull);
  const found = issueOf(pull, repo);
  if ('why' in found) return { removals: [], why: found.why };
  try {
    const removals = approvedRemovals(readApproval(specPr(repo), repo), found.issue);
    const why = removals.length ? '' : `the merged approval lists none for #${found.issue}`;
    return { removals, why };
  } catch (err) {
    if (!(err instanceof ApprovalError)) throw err;
    return { removals: [], why: `the approval can't be read: ${err.message}` };
  }
}

/** What GitHub has at a path, or null when it has nothing there. @param {string} path @returns {any} */
export function getIfThere(path) {
  try {
    return ghJson(['api', path]);
  } catch (err) {
    if (err instanceof GitHubUnavailableError && /HTTP 404/.test(err.message)) return null;
    throw err;
  }
}

/**
 * The files as they were where the PR's branch left its base, which is what its diff is made from.
 * Null for one that isn't there, or that GitHub gives no text of, such as one above 1 MB.
 * @param {Pull} pull @param {Set<string>} files
 * @returns {Map<string, string | null>}
 */
function filesBefore(pull, files) {
  /** @type {Map<string, string | null>} */
  const before = new Map();
  if (!files.size) return before;
  const at = `repos/${repoOf(pull)}`;
  const range = `${encodeURIComponent(pull.baseRefName ?? '')}...${pull.headRefOid}`;
  const commit = getIfThere(`${at}/compare/${range}?per_page=1`)?.merge_base_commit?.sha;
  for (const file of files) {
    const path = file.split('/').map(encodeURIComponent).join('/');
    const found = commit ? getIfThere(`${at}/contents/${path}?ref=${commit}`) : null;
    const isText = found?.type === 'file' && found.encoding === 'base64';
    before.set(file, isText ? Buffer.from(found.content, 'base64').toString('utf8') : null);
  }
  return before;
}

/**
 * Runs the constraint check on a PR. Only one that removes something needs its approval, so every
 * other is checked without it. `note` says why nothing may be removed, when that decided it.
 * @param {number} pr @param {string} [repo] owner/name, or the one of this folder
 * @returns {{ findings: import('./constraint-check.mjs').Finding[], note: string }}
 */
export function checkPull(pr, repo) {
  const diff = ghRun(['pr', 'diff', String(pr), ...(repo ? ['--repo', repo] : [])]);
  const findings = checkDiff(diff);
  if (!findings.some(({ rule }) => REMOVES.has(rule))) return { findings, note: '' };
  /** @type {Pull} */
  const pull = ghJson([
    'pr',
    'view',
    String(pr),
    ...(repo ? ['--repo', repo] : []),
    '--json',
    'body,headRefName,headRefOid,baseRefName,isCrossRepository,url',
  ]);
  const { removals, why } = removalsFor(pull);
  if (why) return { findings, note: `this PR may remove no test or assertion: ${why}` };
  const lose = new Set(findings.flatMap(({ rule, file }) => (REMOVES.has(rule) ? file : [])));
  const named = removals.flatMap(({ file, test }) => (test !== null && lose.has(file) ? file : []));
  const before = filesBefore(pull, new Set(named));
  return { findings: checkDiff(diff, { removals, before }), note: '' };
}

// @ts-check
// What the owner approved by merging a spec PR: which issues to build, the most agent calls Build
// may use for them (spec R5, ADR 5), and the tests that each may remove (ADR 17). The PR adds
// spec/cycles/<slug>/approval.json, and it's read from the PR's merge commit on main, so nobody can
// change it afterwards.
import { ghJson, GitHubUnavailableError } from './gh.mjs';

/** The slug of a product's first cycle. */
export const FIRST_CYCLE = 'v1';
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const APPROVAL = /^spec\/cycles\/([^/]+)\/approval\.json$/;
/** Where every cycle's files are. A product with this folder is no older than 0.11.0. */
const CYCLES = 'spec/cycles';
/** Files GitHub gives at a time, and the most it gives for one PR. */
const PAGE = 100;
const MAX_FILES = 3000;

/** @typedef {{ file: string, test: string | null }} ApprovedRemoval test: null is the whole file */
/**
 * @typedef {object} Approval
 * @property {string} cycle
 * @property {number[]} issues
 * @property {number} buildBudget
 * @property {Record<string, ApprovedRemoval[]>} [removals]  by issue number. Left out when there are none
 */

/** The approval file can't be used. It's never replaced by a default. */
export class ApprovalError extends Error {
  /** @param {string} message @param {{ missing?: boolean }} [options] missing: there is no file */
  constructor(message, { missing = false } = {}) {
    super(message);
    this.missing = missing;
  }
}

/** @param {string} slug */
export const isSlug = (slug) => slug.length <= 50 && SLUG.test(slug);

/** @param {string} slug */
export const approvalPath = (slug) => `spec/cycles/${slug}/approval.json`;

/** The branch of a cycle's spec PR. @param {string} slug */
export const specBranch = (slug) =>
  slug === FIRST_CYCLE ? 'factory/spec' : `factory/spec-${slug}`;

/** Build's ceiling: half as much again as its estimate, and enough for one small issue. @param {number} build */
export const buildCeiling = (build) => Math.max(40, Math.ceil(build * 1.5));

/** A test's name on one line, with nothing in it that the owner wouldn't see. @param {unknown} test */
export const isTestName = (test) =>
  typeof test === 'string' && /\S/.test(test) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(test);

/** A file's own path from the repo's root, as a diff has it. @param {unknown} file */
const isPath = (file) =>
  typeof file === 'string' &&
  !/[\s#\\]/.test(file) &&
  file.split('/').every((name) => !['', '.', '..'].includes(name));

/** @param {any} removal */
const isRemoval = (removal) =>
  removal !== null &&
  typeof removal === 'object' &&
  Object.keys(removal).sort().join() === 'file,test' &&
  isPath(removal.file) &&
  (removal.test === null || isTestName(removal.test));

/**
 * What's wrong with an approval's removals, or ''. An empty list is wrong too: it's left out then.
 * @param {any} removals @param {number[]} issues those it approves
 */
function badRemovals(removals, issues) {
  if (
    removals === null ||
    typeof removals !== 'object' ||
    Array.isArray(removals) ||
    !Object.keys(removals).length
  )
    return 'its removals must be lists of tests by issue number, or left out when there are none';
  for (const [issue, list] of Object.entries(removals)) {
    if (!/^[1-9]\d*$/.test(issue))
      return `its removals have "${issue}", which isn't an issue number`;
    if (!issues.includes(Number(issue)))
      return `its removals have issue #${issue}, which it doesn't list`;
    if (!Array.isArray(list) || !list.length || !list.every(isRemoval))
      return `its removals for #${issue} must be a list of { "file", "test" }: a file's path from the repo's root, and a test's name or null for the whole file`;
    if (new Set(list.map(({ file, test }) => JSON.stringify([file, test]))).size !== list.length)
      return `its removals for #${issue} name the same test twice`;
  }
  return '';
}

/**
 * Checks an approval, from a file or about to be one.
 * @param {any} value @param {string} slug the folder it's in
 * @returns {Approval}
 */
export function checkApproval(value, slug) {
  const whole = (/** @type {unknown} */ n) => Number.isSafeInteger(n) && Number(n) > 0;
  const { cycle, issues, buildBudget, removals } = value ?? {};
  const problem =
    cycle !== slug || !isSlug(slug)
      ? `its cycle must be "${slug}", the name of its folder: lowercase words joined by hyphens`
      : !Array.isArray(issues) || !issues.length || !issues.every(whole)
        ? 'its issues must be a list of issue numbers'
        : new Set(issues).size !== issues.length
          ? 'it lists an issue twice'
          : !whole(buildBudget)
            ? 'its buildBudget must be a whole number above 0'
            : removals !== undefined
              ? badRemovals(removals, issues)
              : '';
  if (problem) throw new ApprovalError(`${approvalPath(slug)} is wrong: ${problem}`);
  return { cycle, issues, buildBudget, ...(removals === undefined ? {} : { removals }) };
}

/**
 * The tests that one issue's PR may remove. None without an approval, or for an issue it gives none.
 * @param {Approval | null} approval from readApproval
 * @param {number} issue
 * @returns {ApprovedRemoval[]}
 */
export const approvedRemovals = (approval, issue) => approval?.removals?.[String(issue)] ?? [];

/**
 * The approval a merged spec PR brought in, or null when it's from before 0.11.0, which had none.
 * Throws ApprovalError when there is one that can't be used, or should be one.
 * @param {number} pr @param {string} repo owner/name
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {Approval | null}
 */
export function readApproval(pr, repo, options = {}) {
  /** @type {{ state: string, baseRefName: string, mergeCommit: { oid: string } | null }} */
  const view = ghJson(
    ['pr', 'view', String(pr), '--repo', repo, '--json', 'state,baseRefName,mergeCommit'],
    options,
  );
  const commit = view.mergeCommit?.oid;
  if (view.state !== 'MERGED' || view.baseRefName !== 'main' || !commit) {
    throw new ApprovalError(`PR #${pr} isn't merged into main, so it approves nothing`);
  }
  /** @type {{ filename: string, status: string }[]} */
  const files = [];
  for (let page = 1; ; page += 1) {
    const some = ghJson(
      ['api', `repos/${repo}/pulls/${pr}/files?per_page=${PAGE}&page=${page}`],
      options,
    );
    files.push(...some);
    if (some.length < PAGE) break;
    if (files.length >= MAX_FILES) {
      throw new ApprovalError(`PR #${pr} changes too many files to find its approval`);
    }
  }
  const slugs = files
    .filter((f) => f.status !== 'removed')
    .flatMap((f) => APPROVAL.exec(f.filename)?.[1] ?? []);
  if (!slugs.length) {
    if (
      files.some((f) => f.filename.startsWith(`${CYCLES}/`)) ||
      hasCycles(repo, commit, options)
    ) {
      throw new ApprovalError(
        `PR #${pr} adds no approval file (${CYCLES}/<slug>/approval.json), so it approves nothing`,
        { missing: true },
      );
    }
    return null;
  }
  if (slugs.length > 1) {
    throw new ApprovalError(
      `PR #${pr} changes ${slugs.length} approval files, and only one counts`,
    );
  }
  const path = approvalPath(slugs[0]);
  const file = ghJson(['api', `repos/${repo}/contents/${encodeURI(path)}?ref=${commit}`], options);
  let value;
  try {
    value = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
  } catch {
    throw new ApprovalError(`${path} isn't JSON, as merged in PR #${pr}`);
  }
  return checkApproval(value, slugs[0]);
}

/** @param {string} repo @param {string} commit @param {Parameters<typeof readApproval>[2]} options */
function hasCycles(repo, commit, options) {
  try {
    ghJson(['api', `repos/${repo}/contents/${CYCLES}?ref=${commit}`], options);
    return true;
  } catch (err) {
    if (err instanceof GitHubUnavailableError && /HTTP 404/.test(err.message)) return false;
    throw err;
  }
}

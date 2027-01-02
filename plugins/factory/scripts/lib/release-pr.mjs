// @ts-check
// The one place for a release PR's state (docs/adr/0015-draft-until-ready.md): finding it, which commit Verify checked,
// which setup steps are still open, and making it a draft or ready for review. What can't be read is an error, and never
// "nothing is open". It asks GitHub through REST on every machine, so it behaves the same in a cloud session.
import { spawnSync } from 'node:child_process';
import { allSteps, selectSteps } from './checklist.mjs';
import { readApproval } from './cycle.mjs';
import { GitHubUnavailableError, ghJson, ghRun } from './gh.mjs';
import { onlyBumped } from './only-bumped.mjs';
import { PLUGIN_ROOT } from './plugin.mjs';
import { PRODUCT_FILE, parseProduct } from './product.mjs';
import { ledgerOf, specPr } from './removals.mjs';
import { checkRecord, lacksValue, parseRecord, releaseSteps, setupPath } from './setup-record.mjs';
import { sleepSync } from './sleep.mjs';

/** @typedef {import('./checklist.mjs').Step} Step */
/**
 * @typedef {object} ReleasePull
 * @property {number} number
 * @property {'open' | 'closed' | 'merged'} state
 * @property {boolean} draft
 * @property {boolean | null} mergeable false for a conflict with main, and null while GitHub doesn't say. A list never does
 * @property {string} body
 * @property {string} head the commit that the PR has
 * @property {boolean} release whether it's from develop into main, in the same repo
 */

// ---- The PR

/** @param {any} raw as REST gives it @returns {ReleasePull} */
function toPull(raw) {
  const { number, state, draft, body, base, head } = raw ?? {};
  if (
    !Number.isSafeInteger(number) ||
    !['open', 'closed'].includes(state) ||
    typeof draft !== 'boolean' ||
    !/^[0-9a-f]{40}$/.test(head?.sha) ||
    !base?.ref
  )
    throw new GitHubUnavailableError("GitHub's answer about the release PR can't be read");
  const repo = base.repo?.full_name;
  return {
    number,
    state: raw.merged_at ? 'merged' : state,
    draft,
    mergeable: typeof raw.mergeable === 'boolean' ? raw.mergeable : null,
    body: body ?? '',
    head: head.sha,
    release:
      base.ref === 'main' &&
      head.ref === 'develop' &&
      Boolean(repo) &&
      head.repo?.full_name === repo,
  };
}

/** @param {string} repo owner/name @param {number} number */
export const readPull = (repo, number) => toPull(ghJson(['api', `repos/${repo}/pulls/${number}`]));

/** The open release PR, or null when there is none. @param {string} repo @returns {ReleasePull | null} */
export function findReleasePr(repo) {
  const wanted = new URLSearchParams({
    ...{ state: 'open', base: 'main', head: `${repo.split('/')[0]}:develop` },
  });
  const found = ghJson(['api', `repos/${repo}/pulls?${wanted}`]);
  if (!Array.isArray(found))
    throw new GitHubUnavailableError("GitHub's list of open PRs can't be read");
  return found.map(toPull).find((pull) => pull.release && pull.state === 'open') ?? null;
}

/**
 * Makes the PR a draft or ready for review, and reads it again: only GitHub says whether that worked.
 * @param {string} repo @param {number} number @param {boolean} draft
 * @returns {{ pull: ReleasePull, why: string }} why it's still as it was, or ''
 */
export function setDraft(repo, number, draft) {
  let why = '';
  try {
    if (draft) ghRun(['pr', 'ready', String(number), '--repo', repo, '--undo']);
    else ghRun(['pr', 'ready', String(number), '--repo', repo]);
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    why = err.message;
  }
  for (let left = why ? 0 : 2; ; left -= 1) {
    const pull = readPull(repo, number);
    if (pull.draft === draft) return { pull, why: '' };
    if (left === 0) return { pull, why: why || 'GitHub still shows it as it was' };
    sleepSync(1000);
  }
}

/**
 * Makes an open PR a draft, so that it can't be merged. Changes nothing when it's one already, or isn't open any more.
 * Throws GitHubUnavailableError when it's still ready for review afterwards, or can't be read.
 * @param {string} repo @param {number} number
 * @returns {boolean} whether it was changed
 */
export function makeDraft(repo, number) {
  const pull = readPull(repo, number);
  if (pull.state !== 'open' || pull.draft) return false;
  const { pull: now, why } = setDraft(repo, number, true);
  if (why && now.state === 'open')
    throw new GitHubUnavailableError(`PR #${number} couldn't be made a draft: ${why}`);
  return true;
}

// ---- Its body

/** The line that names the commit Verify checked, in a body from before the marker. */
const DOSSIER_SHA = /^- (?:Staging|Preview): .* \(sha ([0-9a-f]{7,40})\)\s*$/m;

/** The marker for the commit that Verify checked. @param {string} sha all 40 characters */
export function verifiedMarker(sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`"${sha}" isn't a whole commit id`);
  return `<!-- factory:verified sha=${sha} -->`;
}

/** The commit in the marker, or '' without one that is certain. @param {string} body */
export function verifiedSha(body) {
  const markers = body.match(/<!--\s*factory:verified\b[^>]*>/g) ?? [];
  const shas = new Set(
    markers.map((m) => /^<!--\s*factory:verified\s+sha=([0-9a-f]{40})\s*-->$/.exec(m)?.[1] ?? ''),
  );
  return shas.size === 1 ? [...shas][0] : '';
}

/**
 * The commit that a release PR describes, or ''. One that an older version opened has no marker, and is ready for review:
 * there its line of evidence says it, with the start of the commit's id. A draft needs the marker, as release-ready.mjs does.
 * @param {{ body: string, isDraft?: boolean }} pr
 */
export function describedSha({ body, isDraft }) {
  if (isDraft || body.includes('factory:verified')) return verifiedSha(body);
  return DOSSIER_SHA.exec(body)?.[1] ?? '';
}

/** The part of the body with the setup steps that the release waits for. */
export const SETUP_HEADING = 'Before you can merge';
const STEP_ID = /^[a-z0-9][a-z0-9-]*$/;

/** @typedef {{ id: string | null, ticked: boolean, text: string }} Box  id: null for a line that doesn't begin with one */

/** The line of a step, as boxesOf reads it. `ticked` only ever keeps the owner's own tick. @param {{ id: string, text: string, ticked?: boolean }} box */
export function boxLine({ id, text, ticked = false }) {
  if (!STEP_ID.test(id)) throw new Error(`"${id}" isn't a step's id`);
  return `- [${ticked ? 'x' : ' '}] ${id}: ${text.replace(/\s+/g, ' ').trim()}`;
}

/** Before a line's own text: its indent, and the mark of a quote or a list. */
const LEAD = '^[\\s>]*(?:(?:[-*+]|\\d+[.)])\\s+)?';
const FENCE = new RegExp(`${LEAD}(\`{3,}(?!.*\`)|~{3,})`);
const COMMENT = new RegExp(`${LEAD}<!--(?!.*-->)`);
const BOX = /^[\s>]*(?:[-*+]|\d+[.)])\s+\[(\s*[xX]?\s*)\]\s*(.*?)\s*$/;
/** A box that GitHub shows as one. Further in, the line can be code. */
const SHOWN = /^(?: {0,3}>)* {0,3}(?:[-*+]|\d+[.)]) {1,4}\[/;

/**
 * The boxes under "Before you can merge". The owner can have edited the body by hand, and GitHub then gives it other line
 * ends. This is no full reading of markdown, so it errs to what is open: a tick counts only where GitHub surely shows a box,
 * and a box without one counts also in code or in a comment.
 * @param {string} body
 * @returns {Box[]}
 */
export function boxesOf(body) {
  /** @type {Box[]} */
  const boxes = [];
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  // The level of the heading that we're under, or 0.
  let level = 0;
  let fence = '';
  let comment = false;
  for (const [at, line] of lines.entries()) {
    const hidden = fence !== '' || comment;
    if (fence) {
      const end = /^[\s>]*(`{3,}|~{3,})\s*$/.exec(line)?.[1] ?? '';
      if (end.startsWith(fence)) fence = '';
    } else if (comment) comment = !line.includes('-->');
    else {
      fence = FENCE.exec(line)?.[1] ?? '';
      comment = COMMENT.test(line);
    }

    const marks = /^ {0,3}(#{1,6})\s/.exec(line)?.[1].length ?? 0;
    const words = line.replace(/[#*_:\s]+/g, ' ').trim();
    if (words.toLowerCase() === SETUP_HEADING.toLowerCase()) {
      // In bold, or with a line under it, it's a heading to its reader too.
      level = marks || (/^ {0,3}=+\s*$/.test(lines[at + 1] ?? '') ? 1 : 2);
      continue;
    }
    if (marks && marks <= level && !hidden) level = 0;

    const [, tick, text] = BOX.exec(line) ?? [];
    if (!level || tick === undefined) continue;
    const ticked = /^[xX]$/.test(tick);
    if (ticked && (hidden || !SHOWN.test(line))) continue;
    const id = /^([^\s:]+)\s*:/.exec(text)?.[1] ?? '';
    boxes.push({ id: STEP_ID.test(id) ? id : null, ticked, text });
  }
  return boxes;
}

// ---- develop, in this checkout

/** @param {string[]} args */
function git(...args) {
  const out = spawnSync('git', args, { encoding: 'utf8', timeout: 120_000, maxBuffer: Infinity });
  if (out.status === 0) return out.stdout;
  const [line] = (out.stderr || String(out.error ?? '')).trim().split('\n');
  throw new Error(`git ${args[0]}: ${line}`);
}

/** The newest commit of develop, fetched now. It names the branch in full, so a clone of one branch has it too. */
export function fetchDevelop() {
  try {
    git('fetch', '--quiet', 'origin', '+refs/heads/develop:refs/remotes/origin/develop');
    return git('rev-parse', '--verify', 'refs/remotes/origin/develop^{commit}').trim();
  } catch (err) {
    throw new GitHubUnavailableError(
      `develop can't be fetched: ${/** @type {Error} */ (err).message}`,
    );
  }
}

/**
 * Whether a commit of develop is what Verify checked, but for the version bump.
 * @param {string} verified from verifiedSha @param {string} develop
 */
export function isVerified(verified, develop) {
  if (verified === develop) return true;
  try {
    git('cat-file', '-e', `${verified}^{commit}`);
  } catch {
    throw new Error(
      `this checkout doesn't have ${verified.slice(0, 7)}, the commit that Verify checked, so what changed since can't be told. Run /factory:verify again`,
    );
  }
  return onlyBumped(verified, develop);
}

/** The repo's files at a commit, under a path. @param {string} commit @param {string} path */
const filesAt = (commit, path) =>
  git('ls-tree', '-r', '-z', '--name-only', '--full-tree', commit, '--', path)
    .split('\0')
    .filter(Boolean);

/** The product's settings at a commit, or null when it has none. @param {string} commit */
const settingsAt = (commit) =>
  filesAt(commit, PRODUCT_FILE).includes(PRODUCT_FILE)
    ? parseProduct(git('show', `${commit}:${PRODUCT_FILE}`))
    : null;

// ---- The setup that the release waits for

/**
 * @typedef {object} Setup
 * @property {Step[]} steps every step of a product that the plugin knows
 * @property {{ step: Step, waitsFor: string | null }[]} holding those that the release waits for, by this cycle's record
 * @property {() => import('./setup-record.mjs').Settings} settings the product's, read when a step gives a value
 */

/**
 * Which setup steps hold the release, by this cycle's setup.json at a commit of develop: those that wait, that the record
 * lacks, or that lack the value they give. An earlier cycle's record doesn't count: it stays as it was at its own Gate 1.
 * None for a product without a record. Throws when one can't be read or used.
 * @param {string} repo owner/name @param {string} commit
 * @returns {Setup}
 */
export function setupAt(repo, commit) {
  const values = {
    ...{ repo, name: repo.split('/')[1] },
    pluginRoot: PLUGIN_ROOT.replace(/\\/g, '/').replace(/\/$/, ''),
  };
  const all = allSteps();
  /** @type {ReturnType<typeof settingsAt> | undefined} */
  let read;
  const settings = () => (read === undefined ? (read = settingsAt(commit)) : read);
  /** @type {Setup} */
  const setup = {
    ...{ steps: selectSteps(all, { scope: 'product', values }), holding: [], settings },
  };

  const records = filesAt(commit, 'spec/cycles/').filter((file) => /\/setup\.json$/.test(file));
  if (!records.length) return setup;
  const cycle = readApproval(specPr(repo), repo)?.cycle;
  const path = cycle ? setupPath(cycle) : '';
  if (!records.includes(path)) return setup;

  const states = parseRecord(git('show', `${commit}:${path}`), path);
  const product = settings();
  const platforms = product?.platforms ?? ledgerOf(repo).platforms;
  if (!Array.isArray(platforms) || !platforms.length)
    throw new Error("the product's platforms can't be read, so neither can the setup it needs");
  const stores = product?.mobile?.stores;
  const needed = releaseSteps(
    selectSteps(all, { scope: 'product', platforms, ...(stores ? { stores } : {}), values }),
  );
  if (!needed.length) throw new Error('the list of setup steps has none for the release');
  const recorded = needed.filter((step) => Object.hasOwn(states, step.id));
  const empty = (/** @type {Step} */ step) =>
    states[step.id] !== 'waiting' && lacksValue(step, product) !== '';
  // A step that lacks its value holds the release. Any other problem with the record is an error.
  const rest = recorded.filter((step) => !empty(step));
  const waiting = rest.length ? checkRecord(states, rest, path, product) : [];
  setup.holding = needed
    .filter((step) => !rest.includes(step) || states[step.id] === 'waiting')
    .map((step) => ({
      step,
      waitsFor: waiting.find((w) => w.step.id === step.id)?.waitsFor ?? null,
    }));
  return setup;
}

/**
 * @typedef {object} OpenStep
 * @property {string | null} id
 * @property {string} why what is still missing, in plain words
 * @property {string | null} waitsFor @property {string | null} gives
 * @property {string | null} do @property {string | null} link @property {string | null} see
 */

/**
 * The steps that still hold the release: each that the record has, and each box in the body. One is done only when all its
 * boxes are ticked and the value that it gives is on develop.
 * @param {string} body @param {Setup} setup
 * @returns {OpenStep[]}
 */
export function openSteps(body, { steps, holding, settings }) {
  const boxes = boxesOf(body);
  const ids = new Set([...holding.map((h) => h.step.id), ...boxes.map((b) => b.id)]);
  /** @type {OpenStep[]} */
  const open = [];
  for (const id of ids) {
    if (id === null) continue;
    const held = holding.find((h) => h.step.id === id);
    const step = held?.step ?? steps.find((s) => s.id === id);
    const own = boxes.filter((b) => b.id === id);
    const why = [
      !own.length
        ? `it has no box under "${SETUP_HEADING}"`
        : own.every((b) => b.ticked)
          ? ''
          : "its box isn't ticked",
      step?.gives ? lacksValue(step, settings()) : '',
    ].filter(Boolean);
    if (!why.length) continue;
    const { gives = null, link = null, see = null } = step ?? {};
    open.push({
      ...{ id, why: why.join(', and '), waitsFor: held?.waitsFor ?? null, gives },
      ...{ do: step?.do ?? null, link, see },
    });
  }
  // Someone wrote a box of their own, or changed the start of a line.
  for (const { text } of boxes.filter((b) => b.id === null && !b.ticked))
    open.push({
      ...{ id: null, why: `the box "${text}" isn't ticked`, waitsFor: null, gives: null },
      ...{ do: null, link: null, see: null },
    });
  return open;
}

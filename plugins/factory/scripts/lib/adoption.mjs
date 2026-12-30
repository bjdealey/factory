// @ts-check
// Where the adoption of an existing repo is (spec/interfaces.md, "Where an adoption is"), from GitHub
// alone: a new session has nothing else. Read-only, and it guesses nothing: when GitHub can't be read,
// GitHubUnavailableError goes to the caller.
import { GitHubUnavailableError, ghJson } from './gh.mjs';
import { PRODUCT_FILE, parseProduct } from './product.mjs';

/**
 * - `none`: nothing has started, or this repo isn't being adopted
 * - `open`: the adoption PR waits for the owner
 * - `closed`: it was closed without merging, or main doesn't have what it merged
 * - `merged`: the factory's settings are on main, and develop isn't there yet
 * - `define`: develop is there too, and no spec PR
 * - `past`: the pipeline has the rest: a spec PR is open or merged, or the product wasn't adopted
 * @typedef {'none' | 'open' | 'closed' | 'merged' | 'define' | 'past'} AdoptionState
 */
/**
 * @typedef {object} Where
 * @property {AdoptionState} state
 * @property {string | null} pr  the adoption PR's link
 * @property {import('./product.mjs').Product | null} settings  from main
 * @property {{ who: 'you' | 'claude' | 'nobody', text: string, command: string | null, url: string | null }} next
 */

/**
 * @param {string} repo owner/name
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {Where}
 */
export function whereAdoption(repo, options = {}) {
  const settings = settingsOnMain(repo, options);
  if (settings && !settings.existing) return found('past', null, settings);
  /** @type {{ state: string, headRefName: string, isCrossRepository: boolean }[]} */
  const intoMain = ghJson(
    [
      'pr',
      'list',
      '--repo',
      repo,
      '--base',
      'main',
      '--state',
      'all',
      '--limit',
      '1000',
      '--json',
      'state,headRefName,isCrossRepository',
    ],
    options,
  );
  // One closed without merging was given up, as `ledger rebuild` reads it.
  const spec = intoMain.some(
    (pr) =>
      !pr.isCrossRepository &&
      /^factory\/spec(?:-|$)/.test(pr.headRefName) &&
      pr.state !== 'CLOSED',
  );
  if (settings) {
    // A fork or a copy of an adopted product has its settings, and not its PR.
    const adopted = intoMain.some(
      (pr) => !pr.isCrossRepository && pr.headRefName === 'factory/adopt' && pr.state === 'MERGED',
    );
    if (spec || !adopted) return found('past', null, settings);
    /** @type {{ ref: string }[]} */
    const refs = ghJson(['api', `repos/${repo}/git/matching-refs/heads/develop`], options);
    const develop = refs.some(({ ref }) => ref === 'refs/heads/develop');
    return found(develop ? 'define' : 'merged', null, settings);
  }
  /** @type {{ number: number, state: string, url: string, isCrossRepository: boolean }[]} */
  const adoptions = ghJson(
    [
      'pr',
      'list',
      '--repo',
      repo,
      '--head',
      'factory/adopt',
      '--state',
      'all',
      '--json',
      'number,state,url,isCrossRepository',
    ],
    options,
  );
  const [pr] = adoptions.filter((p) => !p.isCrossRepository).sort((a, b) => b.number - a.number);
  if (!pr) return found(spec ? 'past' : 'none', null, null);
  if (pr.state === 'OPEN') return found('open', pr.url, null);
  const where = found('closed', pr.url, null);
  // Merged into another branch, or taken out of main again.
  if (pr.state === 'MERGED')
    where.next.text =
      "The PR that adds the factory was merged, but main doesn't have the factory's settings. See where it went, or start again.";
  return where;
}

/** @param {AdoptionState} state @param {string | null} pr @param {Where['settings']} settings @returns {Where} */
const found = (state, pr, settings) => ({ state, pr, settings, next: nextStep(state, pr) });

/** How to go on after the merge: the guard is on only in a session that started with it. */
export const AFTER_MERGE =
  'After that, on a computer, get it into your folder with `git switch main` and `git pull`. Then start a new session there and run /factory:start --continue.';

/** @param {AdoptionState} state @param {string | null} url @returns {Where['next']} */
function nextStep(state, url) {
  const go = '/factory:start --continue';
  const start = '/factory:start "<idea>"';
  switch (state) {
    case 'none':
      return {
        ...{ who: 'you', command: start, url },
        text: 'The factory has nothing going on in this repo. Start with what you want built.',
      };
    case 'open':
      return {
        ...{ who: 'you', command: null, url },
        text: `The PR that adds the factory to this repo waits for you to merge it. ${AFTER_MERGE}`,
      };
    case 'closed':
      return {
        ...{ who: 'you', command: start, url },
        text: 'The PR that adds the factory was closed without merging. Reopen it to go on, or start again.',
      };
    case 'merged':
      return {
        ...{ who: 'claude', command: go, url },
        text: 'The factory is in this repo. Check that nothing was lost, make develop, then write the spec.',
      };
    case 'define':
      return {
        ...{ who: 'claude', command: go, url },
        text: 'Finish Define (spec, plan, issues) and open the spec PR.',
      };
    default:
      return {
        ...{ who: 'claude', command: '/factory:resume', url },
        text: 'This is a factory product already. Rebuild its ledger from GitHub and go on.',
      };
  }
}

/** The settings on main, or null when it has none. @param {string} repo @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} options */
function settingsOnMain(repo, options) {
  let file;
  try {
    file = ghJson(['api', `repos/${repo}/contents/${PRODUCT_FILE}?ref=main`], options);
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError) || !/HTTP 404/.test(err.message)) throw err;
    // GitHub also says 404 for a repo that it won't show.
    ghJson(['api', `repos/${repo}`], options);
    return null;
  }
  return parseProduct(Buffer.from(file.content, 'base64').toString('utf8'));
}

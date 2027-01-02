// @ts-check
// What the owner dropped from the design after Gate 1 (spec R1.12): an issue's marker names the controls and the comment on
// the release PR that asks for it. Anyone can write an issue or a comment on a public repo, so neither counts by itself.
import { TRUSTED, REPLY_MARKER } from '../wait-pr.mjs';
import { SCREENS_FILE } from './design.mjs';
import { GitHubUnavailableError, ghJson } from './gh.mjs';
import { getIfThere, issueOf } from './removals.mjs';
import { taskDrops } from './task-issue.mjs';

/** @typedef {{ control: string, does: string, issue: number, comment: string }} Dropped */

/**
 * The controls that the owner dropped, and a warning for each that an issue drops and that is still expected.
 * @param {string} repo owner/name
 * @param {string} sha  the commit of develop that the design is read from
 * @param {import('./design.mjs').Control[]} controls  the design's
 * @param {import('./develop-design.mjs').DevelopDesign['screens']} screens
 * @returns {{ dropped: Dropped[], warnings: string[] }}
 */
export function readDropped(repo, sha, controls, screens) {
  /** @type {{ number: number, state: string, stateReason?: string | null, body: string, createdAt: string }[]} */
  const issues = ghJson([
    'issue',
    'list',
    '--repo',
    repo,
    '--label',
    'factory:task',
    '--state',
    'closed',
    '--limit',
    '1000',
    '--json',
    'number,state,stateReason,body,createdAt',
  ]);
  const asked = issues.flatMap(({ body, ...issue }) => {
    const drops = taskDrops(body ?? '');
    return drops?.controls.length
      ? [{ ...issue, names: drops.controls, comment: drops.comment }]
      : [];
  });
  if (!asked.length) return { dropped: [], warnings: [] };

  /** @type {(import('./removals.mjs').Pull)[]} */
  const merged = ghJson([
    'pr',
    'list',
    '--repo',
    repo,
    '--state',
    'merged',
    '--base',
    'develop',
    '--limit',
    '1000',
    '--json',
    'body,headRefName,isCrossRepository,url',
  ]);
  const built = new Set(
    merged.flatMap((pull) => {
      const found = issueOf(pull, repo);
      return 'issue' in found ? [found.issue] : [];
    }),
  );
  /** When a screen's pages last changed on develop. For one that isn't drawn, when the list of screens did. */
  const changedAt = (/** @type {string} */ screen) => {
    const files = screens.find(({ id }) => id === screen)?.states.flatMap((s) => s.files);
    const pages = files?.filter((file) => file.endsWith('.html')) ?? [SCREENS_FILE];
    return Math.max(...pages.map((page) => pageChangedAt(repo, sha, page)));
  };
  /** @type {Map<string, Dropped>} */
  const dropped = new Map();
  /** @type {string[]} */
  const warnings = [];
  /** @type {{ number: number, control: string, why: string }[]} */
  const refused = [];
  for (const { number, state, stateReason, names, comment, createdAt } of asked) {
    const known = controls.filter(({ control }) => names.includes(control));
    const refuse = (/** @type {string} */ why, which = known) =>
      refused.push(...which.map(({ control }) => ({ number, control, why })));
    const done =
      state === 'CLOSED' &&
      !['NOT_PLANNED', 'DUPLICATE'].includes(stateReason ?? '') &&
      built.has(number);
    if (!done) {
      refuse('no merged PR closed it');
      continue;
    }
    for (const name of names) {
      if (known.some(({ control }) => control === name)) continue;
      // Drawn again since, so an old name is gone for good.
      if (changedAt(name.split('.')[0]) > Date.parse(createdAt)) continue;
      warnings.push(
        `#${number} drops ${name}, and the design has no control of that name, so nothing is left out for it. It has to be written as <screen>.<control>, as in the design`,
      );
    }
    if (!known.length) continue;
    const read = readComment(repo, comment, createdAt);
    if ('why' in read) {
      refuse(read.why);
      continue;
    }
    for (const one of known) {
      const { control, does, screen } = one;
      // The design was drawn again since, with the owner's yes, so that is what they want now.
      if (changedAt(screen) > read.at)
        refuse("its screen's page was changed after the comment", [one]);
      else if (!dropped.has(control))
        dropped.set(control, { control, does, issue: number, comment });
    }
  }
  // Another issue may drop the same one in a way that counts.
  for (const { number, control, why } of refused)
    if (!dropped.has(control))
      warnings.push(`#${number} says that it drops ${control}, which is still expected: ${why}`);
  return { dropped: [...dropped.values()], warnings };
}

/** When a file last changed on develop. GitHub says, as a cloud session's checkout may lack history. @param {string} repo @param {string} sha @param {string} file */
function pageChangedAt(repo, sha, file) {
  const path = encodeURIComponent(file);
  const [last] = ghJson(['api', `repos/${repo}/commits?sha=${sha}&path=${path}&per_page=1`]);
  const at = Date.parse(last?.commit?.committer?.date);
  if (Number.isNaN(at))
    throw new GitHubUnavailableError(`GitHub doesn't say when ${file} last changed`);
  return at;
}

/**
 * When the owner's comment was made, or why it isn't their word.
 * @param {string} repo @param {string} address @param {string} issueAt  when the issue that names it was made
 * @returns {{ at: number } | { why: string }}
 */
function readComment(repo, address, issueAt) {
  const [, where, pr, id] =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)#issuecomment-(\d+)$/.exec(address) ??
    [];
  if (where?.toLowerCase() !== repo.toLowerCase())
    return { why: "its marker has no address of a comment on this repo's release PR" };
  const pull = getIfThere(`repos/${repo}/pulls/${pr}`);
  const labels = (pull?.labels ?? []).map((/** @type {{ name: string }} */ l) => l.name);
  if (pull?.base.ref !== 'main' || !labels.includes('factory:release'))
    return { why: `the comment that it names is on #${pr}, which isn't a release PR` };
  const comment = getIfThere(`repos/${repo}/issues/comments/${id}`);
  if (String(comment?.html_url).toLowerCase() !== address.toLowerCase())
    return { why: "the comment that it names isn't there" };
  if (!TRUSTED.has(comment.author_association))
    return { why: "the comment that it names is by someone who can't write to this repo" };
  // Claude answers from the owner's account.
  if ((comment.body ?? '').includes(REPLY_MARKER))
    return { why: "the comment that it names is Claude's own" };
  if (!(Date.parse(comment.updated_at) <= Date.parse(issueAt)))
    return { why: 'the comment that it names was changed after the issue was made' };
  return { at: Date.parse(comment.created_at) };
}

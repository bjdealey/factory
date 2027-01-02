#!/usr/bin/env node
// @ts-check
// The part of the spec PR's body that shows the screens this cycle draws or changes. The address of each picture has
// the commit in it, which the PR keeps when its branch is gone, and is one that also shows in a private repo's PR.
import { pathToFileURL } from 'node:url';
import { AccessError, mustGit, onItsBranch } from './extension-access.mjs';
import { changedScreens } from './lib/design-changes.mjs';
import { DESIGN_DIR, checkDesign } from './lib/design.mjs';
import { GitHubUnavailableError, ghJson } from './lib/gh.mjs';
import { quietText } from './lib/public-text.mjs';

const USAGE = `usage: node design-pictures.mjs, in the product's repo, on the spec PR's branch once it's pushed
  prints the Markdown that shows each screen that the PR draws or changes, and nothing for a product without a design
exit codes: 0 printed, 1 the design isn't whole or isn't pushed, or main can't be read, 2 bad usage, 4 GitHub unreachable`;

/** @type {Record<string, string>} */
const STATE_NAMES = {
  'first-use': 'First use',
  'in-use': 'In use',
  'nothing-found': 'Nothing found',
  failed: 'Failed',
};

const escape = (/** @type {string} */ text) =>
  quietText(text)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * @param {import('./lib/design.mjs').Screen[]} screens  those to show
 * @param {string[]} gone  the titles of those that go
 * @param {string} repo  owner/name @param {string} commit
 */
export function pictureLines(screens, gone, repo, commit) {
  const lines = ['## How it looks', ''];
  if (screens.length) lines.push('Merging this PR approves these screens.');
  else lines.push('This PR draws no screen and changes none.');
  if (gone.length) lines.push('', `No longer in the design: ${gone.map(escape).join(', ')}.`);
  for (const { title, width, states } of screens) {
    lines.push('', `### ${escape(title)}`);
    for (const [state, drawn] of Object.entries(states))
      for (const [i, file] of (drawn?.pictures ?? []).entries()) {
        const name = `${STATE_NAMES[state]}${i ? ', dark' : ''}`;
        const path = file.split('/').map(encodeURIComponent).join('/');
        const address = `https://github.com/${repo}/blob/${commit}/${path}?raw=true`;
        lines.push('', `${name}:`, '');
        lines.push(`<img src="${address}" width="${width}" alt="${escape(`${title}: ${name}`)}">`);
      }
  }
  return lines;
}

/** @param {string} cwd @returns {string[]} */
function specPictures(cwd) {
  const design = checkDesign(cwd);
  if (!design.found) return [];
  const [first] = design.problems;
  if (first)
    throw new AccessError(
      `${first.file}: ${first.problem}. check-design.mjs must exit 0 before its pictures are shown`,
    );
  const unread = "git can't be read";
  if (mustGit(cwd, unread, 'status', '--porcelain', '--', DESIGN_DIR).trim())
    throw new AccessError(`${DESIGN_DIR}/ has changes that aren't committed: commit them first`);
  onItsBranch(cwd);
  let changed;
  let gone;
  try {
    ({ changed, gone } = changedScreens(cwd) ?? { changed: new Map(), gone: new Map() });
  } catch (err) {
    throw new AccessError(/** @type {Error} */ (err).message);
  }
  const screens = design.screens.filter(({ id }) => changed.has(id));
  const files = screens.flatMap(({ states }) =>
    Object.values(states).flatMap((drawn) => drawn?.pictures ?? []),
  );
  // A repo of the owner's can ignore pictures, and then status doesn't say that they're missing.
  if (files.length)
    mustGit(cwd, "a picture isn't committed", 'ls-files', '--error-unmatch', '--', ...files);
  const { nameWithOwner } = ghJson(['repo', 'view', '--json', 'nameWithOwner'], { cwd });
  const commit = mustGit(cwd, unread, 'rev-parse', 'HEAD').trim();
  return pictureLines(screens, [...gone.values()], nameWithOwner, commit);
}

/** @param {string[]} argv */
function main(argv) {
  if (argv.length) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    const lines = specPictures(process.cwd());
    if (lines.length) process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  } catch (err) {
    const offline = err instanceof GitHubUnavailableError;
    if (!offline && !(err instanceof AccessError)) throw err;
    process.stderr.write(`design-pictures: ${/** @type {Error} */ (err).message}\n`);
    return offline ? 4 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));

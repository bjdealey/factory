#!/usr/bin/env node
// @ts-check
// The lines that start an extension's spec PR: every site and permission it would have, with what's new since the last
// release marked (spec/interfaces.md, "scripts/extension-access.mjs"). It's what the owner approves by merging, so it
// comes from the committed settings and the released ones, and never from what Claude remembers.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { PRODUCT_FILE, ProductError, addedAccess, parseProduct } from './lib/product.mjs';

const USAGE = `usage: node extension-access.mjs, in an extension's repo, on the spec PR's branch once it's pushed
  prints the lines that start its spec PR: every site and permission in the settings of the commit checked out,
  with those added since the last release marked as new
exit codes: 0 printed, 1 the settings, or the released ones, can't be read, 2 bad usage`;

/** @typedef {{ sites: string[], permissions: string[] }} Access */

/** What stops the list. The message says why. */
export class AccessError extends Error {}

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) =>
  spawnSync('git', args, {
    ...{ cwd, encoding: 'utf8', timeout: 120_000 },
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });

/** @param {string} cwd @param {string} what @param {string[]} args */
export function mustGit(cwd, what, ...args) {
  const out = git(cwd, ...args);
  if (out.status !== 0)
    throw new AccessError(
      `${what}: ${(out.stderr || String(out.error ?? '')).trim().split('\n')[0]}`,
    );
  return out.stdout;
}

/** The extension's settings in the commit checked out. @param {string} cwd */
export function committedAccess(cwd) {
  const file = `:/${PRODUCT_FILE}`;
  if (mustGit(cwd, "git can't be read", 'status', '--porcelain', '--', file).trim())
    throw new AccessError(`${PRODUCT_FILE} has changes that aren't committed: commit them first`);
  const text = mustGit(cwd, `${PRODUCT_FILE} can't be read`, 'show', `HEAD:${PRODUCT_FILE}`);
  const { extension } = parseProduct(text);
  if (!extension) throw new AccessError("this product isn't an extension");
  return extension;
}

/** @param {string} tag */
const version = (tag) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)?.slice(1).map(Number);
/** @param {string} a @param {string} b */
function byVersion(a, b) {
  const [x, y] = [version(a) ?? [], version(b) ?? []];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The newest release's tag. @param {string} cwd */
function newestTag(cwd) {
  const what = "the releases can't be read";
  const listed = mustGit(cwd, what, 'ls-remote', '--tags', '--refs', 'origin');
  const tags = listed.split('\n').map((line) => line.split('refs/tags/')[1]?.trim() ?? '');
  return tags.filter(version).sort(byVersion).at(-1);
}

/**
 * The last release's settings, read from GitHub's tags and not from those in this clone, which can be behind.
 * `access` is null when nothing was released, or when what was released wasn't an extension.
 * @param {string} cwd
 * @param {string} [known]  the last release's tag, when GitHub has said which it is
 * @returns {{ tag: string | null, access: Access | null, key?: unknown }}
 */
export function releasedAccess(cwd, known) {
  const tag = known ?? newestTag(cwd);
  if (!tag) return { tag: null, access: null };

  const cant = `${tag}'s settings can't be read`;
  // The history too, if this clone has only a part of it: it says whether the tag is on main.
  const shallow = git(cwd, 'rev-parse', '--is-shallow-repository').stdout?.trim() === 'true';
  mustGit(
    ...[cwd, cant, 'fetch', '--quiet', '--no-tags', ...(shallow ? ['--unshallow'] : [])],
    ...[
      'origin',
      `+refs/tags/${tag}:refs/factory/released`,
      '+refs/heads/main:refs/remotes/origin/main',
    ],
  );
  // Only what the owner merged was approved. Anyone who can push can make a tag.
  if (
    git(cwd, 'merge-base', '--is-ancestor', 'refs/factory/released', 'refs/remotes/origin/main')
      .status !== 0
  )
    throw new AccessError(`${tag} isn't on main, so it doesn't show what the owner approved`);

  const there = mustGit(
    cwd,
    cant,
    'ls-tree',
    '--full-tree',
    'refs/factory/released',
    '--',
    PRODUCT_FILE,
  );
  if (!there.trim()) return { tag, access: null };
  let extension;
  try {
    ({ extension } = JSON.parse(
      mustGit(cwd, cant, 'show', `refs/factory/released:${PRODUCT_FILE}`),
    ));
  } catch (err) {
    throw err instanceof AccessError ? err : new AccessError(cant);
  }
  if (extension === undefined) return { tag, access: null };
  // Only the lists: a rule made since doesn't matter for what was released.
  const { sites, permissions, key } = extension ?? {};
  for (const list of [sites, permissions])
    if (!Array.isArray(list) || !list.every((one) => typeof one === 'string'))
      throw new AccessError(cant);
  return { tag, access: { sites, permissions }, key };
}

/**
 * @param {Access} now
 * @param {{ tag: string | null, access: Access | null }} released
 */
export function accessLines(now, { tag, access }) {
  const added = addedAccess(access, now);
  const gone = access ? addedAccess(now, access) : { sites: [], permissions: [] };
  const list = (/** @type {'sites' | 'permissions'} */ kind) => [
    ...now[kind].map((one) => `- \`${one}\`${added[kind].includes(one) ? ' **(new)**' : ''}`),
    ...gone[kind].map((one) => `- no longer \`${one.replace(/[`\r\n]/g, '')}\``),
  ];
  const any = added.sites.length + added.permissions.length;
  const since = !access
    ? 'No version of the extension was released yet, so all of it is new.'
    : any
      ? `What **(new)** marks isn't in ${tag}, the last release.`
      : `Nothing is new since ${tag}, the last release.`;
  const wide = now.sites.some((site) => site.startsWith('https://*.'));
  return [
    '## What the extension can reach',
    '',
    `Merging this PR approves all of this. ${since}`,
    '',
    'Sites:',
    '',
    ...list('sites'),
    '',
    'Permissions:',
    '',
    ...list('permissions'),
    '',
    `A path limits only where its script runs: its service worker can read the whole host, as the user who is signed in there.${wide ? ' A `*.` takes in the host itself and every host under it.' : ''}`,
    '',
    "**What the checks can't prove.** No policy of the browser binds the script that runs on a page. Code written to hide a request, or an element or a link that it adds to the page on a path that no flow takes, is left to the reviews.",
  ];
}

/** Refuses a key that isn't the released one's. @param {{ key: string }} now @param {ReturnType<typeof releasedAccess>} released */
export function sameKey(now, released) {
  if (released.access && released.key !== now.key)
    throw new AccessError(
      `the key in ${PRODUCT_FILE} isn't ${released.tag}'s: with another key the browser takes it for another extension, and what people saved is gone. Put the old one back`,
    );
}

/** Refuses a checkout that isn't what the spec PR's branch has on GitHub: that is what merging approves. @param {string} cwd */
export function onItsBranch(cwd) {
  const branch = git(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD').stdout?.trim();
  if (!branch || ['main', 'develop'].includes(branch))
    throw new AccessError(
      `${branch ? `${branch} is` : 'no branch is'} checked out: run this on the spec PR's branch`,
    );
  const ref = `refs/heads/${branch}`;
  const there = mustGit(cwd, `${branch} on GitHub can't be read`, 'ls-remote', 'origin', ref);
  const here = mustGit(cwd, "git can't be read", 'rev-parse', 'HEAD').trim();
  if (there.split(/\s/)[0] !== here)
    throw new AccessError(
      `${branch} on GitHub isn't at the commit checked out here, and the PR has what's on GitHub: push yours, or pull what's there, first`,
    );
}

/** @param {string} cwd */
export function specAccess(cwd) {
  const now = committedAccess(cwd);
  const released = releasedAccess(cwd);
  sameKey(now, released);
  onItsBranch(cwd);
  return accessLines(now, released);
}

/** @param {string[]} argv */
function main(argv) {
  if (argv.length) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    process.stdout.write(`${specAccess(process.cwd()).join('\n')}\n`);
    return 0;
  } catch (err) {
    if (!(err instanceof AccessError || err instanceof ProductError)) throw err;
    process.stderr.write(`extension-access: ${err.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));

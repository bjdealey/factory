// @ts-check
// Whether develop is still what Verify checked, but for the version bump that Verify itself merges afterwards.
// verify-plan.mjs and release-pr.mjs both ask this, so they can't disagree about it.
import { spawnSync } from 'node:child_process';

/** The only files that a version bump changes. */
const BUMP_FILES = ['package.json', 'CHANGELOG.md'];

/** @param {string[]} args */
function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr?.trim()}`);
  return result.stdout;
}

/**
 * Whether `head` comes after `sha` and differs from it only in package.json's version and CHANGELOG.md. False for the
 * same commit, and for whatever this checkout can't tell.
 * @param {string} sha the commit that Verify checked @param {string} head
 */
export function onlyBumped(sha, head) {
  if (!sha || head.startsWith(sha)) return false;
  try {
    git(['merge-base', '--is-ancestor', sha, head]);
    // Otherwise a file that was renamed to one of the two would go unseen, and so would a submodule that is to be ignored.
    const files = git([
      ...['diff', '--name-only', '--no-renames', '--ignore-submodules=none'],
      sha,
      head,
    ])
      .split('\n')
      .filter(Boolean);
    if (files.some((file) => !BUMP_FILES.includes(file))) return false;
    const [before, after] = [sha, head].map((at) => {
      const json = JSON.parse(git(['show', `${at}:package.json`]));
      return JSON.stringify({ ...json, version: '' });
    });
    return before === after;
  } catch {
    // This checkout doesn't have that commit, or no package.json: verify again.
    return false;
  }
}

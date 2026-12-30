// @ts-check
// A clone made for one branch only tracks that one: `git fetch origin develop` succeeds there, but
// leaves origin/develop as it was, or missing. Factory scripts and agents read origin/develop after
// such a fetch, so a clone is first told to track every branch, as an ordinary clone does.
import { spawnSync } from 'node:child_process';

const ALL = 'refs/heads/*:refs/remotes/origin/*';

/**
 * Makes `git fetch origin …` update origin's branches in this clone, worktrees included. It changes
 * only the clone's own git config, and nothing when there's no origin or it does so already.
 * @param {string} [cwd]
 */
export function trackAllBranches(cwd = process.cwd()) {
  const git = (/** @type {string[]} */ args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (git(['remote', 'get-url', 'origin']).status !== 0) return;
  const tracked = (git(['config', '--get-all', 'remote.origin.fetch']).stdout ?? '').split('\n');
  if (tracked.some((line) => line.trim().replace(/^\+/, '') === ALL)) return;
  const added = git(['config', '--add', 'remote.origin.fetch', `+${ALL}`]);
  if (added.status !== 0) {
    throw new Error(`git config failed: ${(added.stderr ?? '').trim().split('\n')[0]}`);
  }
}

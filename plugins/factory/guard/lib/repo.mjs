// @ts-check
// Reads git and ledger state straight from disk, without running git, so the guard stays fast.
// Self-contained on purpose: guard/ is copied into product repos without the rest of the plugin.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * The git directory for the checkout containing `start`, and that checkout's top folder.
 * Follows the `.git` file of a worktree.
 * @param {string} start
 * @returns {{ gitDir: string, top: string } | null}
 */
export function gitDirOf(start) {
  let dir = resolve(start);
  for (;;) {
    const entry = join(dir, '.git');
    if (existsSync(entry)) {
      try {
        if (statSync(entry).isDirectory()) return { gitDir: entry, top: dir };
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(entry, 'utf8'));
        return m ? { gitDir: resolve(dir, m[1].trim()), top: dir } : null;
      } catch {
        return null;
      }
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * The branch checked out at `start`, or null (not a repo, or a detached HEAD).
 * @param {string} start
 */
export function currentBranch(start) {
  const git = gitDirOf(start);
  if (!git) return null;
  try {
    const head = readFileSync(join(git.gitDir, 'HEAD'), 'utf8').trim();
    return /^ref:\s*refs\/heads\/(.+)$/.exec(head)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * The main checkout's top folder (worktrees share it), or null outside a repo.
 * @param {string} start
 */
export function mainCheckout(start) {
  const git = gitDirOf(start);
  if (!git) return null;
  let common = git.gitDir;
  try {
    common = resolve(git.gitDir, readFileSync(join(git.gitDir, 'commondir'), 'utf8').trim());
  } catch {
    // not a worktree
  }
  return basename(common) === '.git' ? dirname(common) : git.top;
}

/**
 * The `.factory` folder of the product repo containing `start`.
 * @param {string} start
 */
export function factoryDir(start) {
  const root = mainCheckout(start);
  return root ? join(root, '.factory') : null;
}

/**
 * The ledger's stage for the repo containing `start`, or null if there's no readable ledger.
 * @param {string} start
 */
export function ledgerStage(start) {
  const dir = factoryDir(start);
  if (!dir) return null;
  try {
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    return typeof ledger?.stage === 'string' ? ledger.stage : null;
  } catch {
    return null;
  }
}

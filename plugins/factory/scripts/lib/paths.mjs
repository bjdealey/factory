// @ts-check
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * The same answer as resolveFactoryDir for the usual layouts (a main checkout, or a linked
 * worktree), but read from files instead of running git, for the SessionStart hook's time
 * budget. A worktree's `.git` is a file naming its git dir, whose `commondir` file points at
 * the main checkout's `.git`.
 * @param {string} [dir] the project folder
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function findFactoryDirFast(dir = process.cwd(), env = process.env) {
  if (env.FACTORY_DIR) return resolve(dir, env.FACTORY_DIR);
  try {
    const dotGit = join(dir, '.git');
    if (statSync(dotGit).isFile()) {
      const gitDir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
      if (gitDir) {
        const worktreeGitDir = resolve(dir, gitDir);
        const common = readFileSync(join(worktreeGitDir, 'commondir'), 'utf8').trim();
        const commonDir = resolve(worktreeGitDir, common);
        if (basename(commonDir) === '.git') return join(dirname(commonDir), '.factory');
      }
    }
  } catch {
    // No .git, or an unusual layout: use the project folder.
  }
  return join(dir, '.factory');
}

/**
 * Finds the product repo's `.factory` folder. It lives in the **main** checkout, so build agents
 * working in git worktrees still share one ledger. `FACTORY_DIR` overrides the lookup (tests,
 * unusual layouts). Outside a git repo it falls back to `<cwd>/.factory`.
 * @param {string} [cwd]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resolveFactoryDir(cwd = process.cwd(), env = process.env) {
  if (env.FACTORY_DIR) return resolve(cwd, env.FACTORY_DIR);
  try {
    const commonDir = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    if (basename(commonDir) === '.git') return join(dirname(commonDir), '.factory');
  } catch {
    // Not inside a git repo, or git isn't installed: use the current folder.
  }
  return join(cwd, '.factory');
}

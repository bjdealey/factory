// @ts-check
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';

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

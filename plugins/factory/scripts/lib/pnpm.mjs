// @ts-check
// `pnpm install`, to create the lockfile CI installs from. FACTORY_PNPM_BIN replaces pnpm in tests
// (a .mjs path runs with Node).
import { spawnSync } from 'node:child_process';

/**
 * Returns what went wrong, or '' when it worked.
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @param {string[]} [flags]
 */
export function pnpmInstall(cwd, env, flags = []) {
  const bin = env.FACTORY_PNPM_BIN;
  const args = ['install', ...flags];
  const options = { cwd, env, encoding: /** @type {const} */ ('utf8'), timeout: 600_000 };
  const r = bin
    ? /\.(c|m)?js$/.test(bin)
      ? spawnSync(process.execPath, [bin, ...args], options)
      : spawnSync(bin, args, options)
    : process.platform === 'win32'
      ? spawnSync(['pnpm', ...args].join(' '), { ...options, shell: true })
      : spawnSync('pnpm', args, options);
  if (r.status === 0) return '';
  const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-15).join('\n');
  return `pnpm install failed:\n${tail || r.error?.message || 'no output'}`;
}

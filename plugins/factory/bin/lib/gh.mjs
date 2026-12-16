// @ts-check
import { execFileSync } from 'node:child_process';

/** `gh` failed or returned something unusable: offline, signed out, or no access (exit 4). */
export class GitHubUnavailableError extends Error {}

/**
 * Runs a read-only `gh` command and parses its JSON output. `FACTORY_GH_BIN` replaces `gh`
 * (tests point it at a stub; a `.mjs` or `.js` path is run with Node).
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {any}
 */
export function ghJson(args, { cwd = process.cwd(), env = process.env } = {}) {
  const bin = env.FACTORY_GH_BIN || 'gh';
  const [command, prefix] = /\.(c|m)?js$/.test(bin) ? [process.execPath, [bin]] : [bin, []];
  const label = `gh ${args.slice(0, 2).join(' ')}`;
  let stdout;
  try {
    stdout = execFileSync(command, [...prefix, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
    });
  } catch (err) {
    const failure = /** @type {{ stderr?: string | Buffer, message?: string }} */ (err);
    const detail = String(failure.stderr || failure.message || err)
      .trim()
      .split('\n')[0];
    throw new GitHubUnavailableError(`\`${label}\` failed: ${detail}`);
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new GitHubUnavailableError(`\`${label}\` didn't return JSON`);
  }
}

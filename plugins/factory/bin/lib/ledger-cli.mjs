// @ts-check
// Records an issue's state through ledger.mjs, for scripts that change GitHub first. A failure
// is a warning, not an error: GitHub is the source of truth and `ledger rebuild` reads it back.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFactoryDir } from './paths.mjs';

const LEDGER = fileURLToPath(new URL('../ledger.mjs', import.meta.url));

/**
 * `ledger issue <n> <state> [--pr <m>]`, when this repo has a ledger.
 * @param {number} issue
 * @param {string} state
 * @param {number} [pr]
 * @returns {string | null} a warning, or null when it was recorded
 */
export function recordIssue(issue, state, pr = 0) {
  if (!existsSync(join(resolveFactoryDir(), 'ledger.json'))) {
    return 'no ledger here, so only GitHub was updated';
  }
  const args = [LEDGER, 'issue', String(issue), state, ...(pr ? ['--pr', String(pr)] : [])];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (result.status === 0) return null;
  const why = (result.stderr || '').trim().split('\n')[0];
  return `the ledger wasn't updated for #${issue} (${why}); run \`ledger rebuild\` later`;
}

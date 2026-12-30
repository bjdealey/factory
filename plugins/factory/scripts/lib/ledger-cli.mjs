// @ts-check
// Runs ledger.mjs for scripts that change GitHub first. A failure is a warning, not an error:
// GitHub is the source of truth and `ledger rebuild` reads it back.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFactoryDir } from './paths.mjs';

const LEDGER = fileURLToPath(new URL('../ledger.mjs', import.meta.url));

/**
 * `ledger <args>`, when this repo has a ledger.
 * @param {string[]} args
 * @returns {string | null} a warning, or null when it was recorded
 */
export function ledger(args) {
  if (!existsSync(join(resolveFactoryDir(), 'ledger.json'))) {
    return 'no ledger here, so only GitHub was updated';
  }
  const result = spawnSync(process.execPath, [LEDGER, ...args], { encoding: 'utf8' });
  if (result.status === 0) return null;
  const why = (result.stderr || '').trim().split('\n')[0];
  return `the ledger wasn't updated (${args.slice(0, 3).join(' ')}: ${why}); run \`ledger rebuild\` later`;
}

/**
 * `ledger issue <n> <state> [--pr <m>]`.
 * @param {number} issue
 * @param {string} state
 * @param {number} [pr]
 */
export const recordIssue = (issue, state, pr = 0) =>
  ledger(['issue', String(issue), state, ...(pr ? ['--pr', String(pr)] : [])]);

// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findFactoryDirFast } from './paths.mjs';
import { sessionSummary } from './summary.mjs';

/**
 * The lines the SessionStart hook prints for `projectDir`: none outside factory products, one
 * line of advice if the ledger is missing or unreadable, else the ledger summary. Local files
 * only, no network.
 * @param {string} projectDir
 * @param {NodeJS.ProcessEnv} env
 * @returns {string[]}
 */
export function sessionLinesFor(projectDir, env) {
  const factoryDir = findFactoryDirFast(projectDir, env);
  if (!existsSync(factoryDir)) return [];
  const ledgerPath = join(factoryDir, 'ledger.json');
  if (!existsSync(ledgerPath)) {
    return ['factory: this checkout has no ledger yet; /factory:resume rebuilds it from GitHub.'];
  }
  try {
    return sessionSummary(JSON.parse(readFileSync(ledgerPath, 'utf8')));
  } catch {
    return [
      'factory: .factory/ledger.json is unreadable; /factory:resume rebuilds it from GitHub.',
    ];
  }
}

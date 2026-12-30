// @ts-check
// The guard and quality gate as product repos carry them, in .factory/hooks/ (SPEC-bootstrap
// rev. 4): cloud sessions see only what's committed, so each repo has its own pinned copy.
// new-repo installs it, update-hooks (run by the owner) replaces it, and doctor says when a
// repo's copy is behind the plugin's or has been changed.
import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { PLUGIN_ROOT } from './plugin.mjs';

/** The plugin's copy. */
export const GUARD_DIR = join(PLUGIN_ROOT, 'guard');
/** Where a product repo keeps its copy, relative to the repo root. */
export const HOOKS_DIR = join('.factory', 'hooks');

/**
 * @param {string} dir
 * @returns {string | null}
 */
export function readVersion(dir) {
  try {
    return readFileSync(join(dir, 'VERSION'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/**
 * Compares dotted versions: negative if a < b, 0 if equal, positive if a > b.
 * @param {string} a
 * @param {string} b
 */
export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let k = 0; k < Math.max(pa.length, pb.length); k++) {
    const diff = (pa[k] ?? 0) - (pb[k] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/**
 * Replaces the repo's .factory/hooks with the plugin's guard. Returns the version installed.
 * @param {string} repoDir
 * @param {{ from?: string }} [options]
 */
export function installHooks(repoDir, { from = GUARD_DIR } = {}) {
  const target = join(repoDir, HOOKS_DIR);
  rmSync(target, { recursive: true, force: true });
  cpSync(from, target, { recursive: true });
  return readVersion(target);
}

/**
 * Files under `dir`, relative, with forward slashes.
 * @param {string} dir
 */
function files(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();
}

/**
 * Whether two folders hold the same files (line endings ignored, since git may convert them).
 * @param {string} a
 * @param {string} b
 */
function sameFiles(a, b) {
  const fa = files(a);
  const fb = files(b);
  if (fa.join('\n') !== fb.join('\n')) return false;
  const read = (/** @type {string} */ dir, /** @type {string} */ f) =>
    readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n');
  return fa.every((f) => read(a, f) === read(b, f));
}

/**
 * How a repo's hooks compare with the plugin's.
 *   none: no .factory/hooks · behind / ahead: older or newer VERSION ·
 *   changed: same VERSION, different files · current: identical
 * @param {string} repoDir
 * @param {{ from?: string }} [options]
 * @returns {{ state: 'none' | 'behind' | 'ahead' | 'changed' | 'current', have: string | null, want: string | null }}
 */
export function hooksStatus(repoDir, { from = GUARD_DIR } = {}) {
  const dir = join(repoDir, HOOKS_DIR);
  const want = readVersion(from);
  if (!existsSync(dir)) return { state: 'none', have: null, want };
  const have = readVersion(dir);
  if (!have || !want) return { state: 'changed', have, want };
  const cmp = compareVersions(have, want);
  if (cmp < 0) return { state: 'behind', have, want };
  if (cmp > 0) return { state: 'ahead', have, want };
  return { state: sameFiles(dir, from) ? 'current' : 'changed', have, want };
}

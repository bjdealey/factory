// @ts-check
// The fix for build-plan's and verify-plan's `develop-has-main` check. CI's sync-develop merges
// main into develop after each push to main, so while its newest run is still going the fix waits
// for it. Otherwise the fix merges by hand, on top of origin's develop, so a stale local develop
// can't make the push fail (T36: sync-develop had already merged, and the push was refused).
import { ghJson } from './gh.mjs';

/** @typedef {{ databaseId: number, status: string, conclusion: string, url: string }} SyncRun */

/**
 * The newest sync-develop run, or null when there's none or GitHub can't say.
 * @param {string} repo
 * @returns {SyncRun | null}
 */
export function newestSyncRun(repo) {
  try {
    const [run = null] = ghJson([
      'run',
      'list',
      '--repo',
      repo,
      '--workflow',
      'sync-develop.yml',
      '--limit',
      '1',
      '--json',
      'databaseId,status,conclusion,url',
    ]);
    return run;
  } catch {
    return null;
  }
}

/**
 * @param {string} repo
 * @param {SyncRun | null | undefined} run the newest sync-develop run
 */
export function syncDevelopFix(repo, run) {
  if (run && run.status !== 'completed') {
    return `Wait for sync-develop, which merges main into develop after each push to main: gh run watch ${run.databaseId} --repo ${repo} --exit-status`;
  }
  return 'Merge main into develop: git fetch origin && git switch develop && git merge --ff-only origin/develop && git merge --no-edit origin/main && git push origin develop';
}

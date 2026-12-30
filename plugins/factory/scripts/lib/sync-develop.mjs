// @ts-check
// The fix for build-plan's and verify-plan's `develop-has-main` check: after a release or hotfix,
// Build or Verify merges main into develop with the owner's sign-in. A workflow can't, because
// GitHub starts no ci for its push and Railway holds a bot's commit until someone approves it.
// Products made before 0.10.1 still have such a workflow, sync-develop, so while its newest run is
// going the fix waits for it. Otherwise the fix merges by hand, on top of origin's develop, so a stale local develop
// can't make the push fail (T36: sync-develop had already merged, and the push was refused).
import { ghJson } from './gh.mjs';
import { GH } from './plugin.mjs';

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
    return `Wait for sync-develop, which merges main into develop after each push to main: ${GH} run watch ${run.databaseId} --repo ${repo} --exit-status`;
  }
  return 'Merge main into develop: git fetch origin && git switch develop && git merge --ff-only origin/develop && git merge --no-edit origin/main && git push origin develop';
}

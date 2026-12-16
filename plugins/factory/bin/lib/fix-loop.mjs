// @ts-check
// Verify's fix loop (SPEC-verify, Phase B): what happens after the checks, and how many loops
// have run. Pure. A loop is one round of found-in-verify issues built and verified again; the
// loop number is read back from the issues' markers, so it survives a closed session.
import { renderTaskIssue } from './task-issue.mjs';

export const MAX_LOOPS = 2;
export const FOUND_MARKER = /<!--\s*factory:found-in-verify loop=(\d+)/;

/**
 * @typedef {object} Finding
 * @property {string} check
 * @property {string} title
 * @property {string} problem
 * @property {string} fix
 * @property {'build' | 'you'} fixBy
 * @property {'low' | 'medium' | 'high'} risk
 * @property {'web' | 'api' | 'shared'} area
 * @property {string} verify
 * @property {string[]} files
 *
 * @typedef {object} VerifyResult
 * @property {'pass' | 'fail' | 'incomplete'} status
 * @property {string[]} missing
 * @property {Finding[]} blocking
 * @property {number} loop
 * @property {{ version: string, pr: number, merged: boolean, notes: string[] } | null} release
 * @property {boolean} [releaseReady]
 *
 * @typedef {object} Decision
 * @property {'release' | 'fix' | 'blocked'} next
 * @property {number} loop the loop the filed issues belong to
 * @property {string} reason
 * @property {Finding[]} file findings to file as issues for Build
 */

/**
 * How many fix loops this build-out has run: the highest loop marker on a found-in-verify
 * issue created since `since` (gate 1).
 * @param {{ body: string, createdAt: string }[]} issues
 * @param {string | null} since
 */
export function currentLoop(issues, since) {
  let loop = 0;
  for (const issue of issues) {
    if (since && issue.createdAt < since) continue;
    const m = FOUND_MARKER.exec(issue.body);
    if (m) loop = Math.max(loop, Number(m[1]));
  }
  return loop;
}

/**
 * What to do with a Verify result.
 * @param {VerifyResult | null} result
 * @param {number} loop fix loops already run
 * @param {number} [maxLoops]
 * @returns {Decision}
 */
export function decide(result, loop, maxLoops = MAX_LOOPS) {
  if (!result || result.status === 'incomplete') {
    const missing = result?.missing?.join(', ') || 'every';
    return {
      next: 'blocked',
      loop,
      reason: `the ${missing} check(s) didn't finish: run /factory:verify again`,
      file: [],
    };
  }
  if (result.status === 'pass') {
    if (result.releaseReady === false) {
      const pr = result.release?.pr ? ` (PR #${result.release.pr})` : '';
      return {
        next: 'blocked',
        loop,
        reason: `every check passed, but the version bump${pr} didn't merge into develop: merge it or fix its checks, then run /factory:verify again`,
        file: [],
      };
    }
    return { next: 'release', loop, reason: 'every check passed', file: [] };
  }
  const forBuild = result.blocking.filter((f) => f.fixBy === 'build');
  const forYou = result.blocking.filter((f) => f.fixBy === 'you');
  if (loop >= maxLoops) {
    const first = result.blocking[0];
    return {
      next: 'blocked',
      loop,
      reason: `${result.blocking.length} blocking finding(s) remain after ${maxLoops} fix loops; first: ${first?.title}: ${first?.fix}`,
      file: [],
    };
  }
  if (forYou.length) {
    const more = forYou.length > 1 ? ` (and ${forYou.length - 1} more)` : '';
    return {
      next: 'blocked',
      loop: forBuild.length ? loop + 1 : loop,
      reason: `${forYou[0]?.title}: ${forYou[0]?.fix}${more}`,
      file: forBuild,
    };
  }
  return {
    next: 'fix',
    loop: loop + 1,
    reason: `${forBuild.length} finding(s) go back through Build (fix loop ${loop + 1} of ${maxLoops})`,
    file: forBuild,
  };
}

/**
 * The issue for a finding: the task-issue format, with a found-in-verify marker.
 * @param {Finding} finding
 * @param {number} loop
 * @param {number} index
 */
export function findingIssue(finding, loop, index) {
  const key = `verify-l${loop}-${finding.check}-${index + 1}`.slice(0, 60);
  const body = renderTaskIssue(
    {
      key,
      title: finding.title,
      goal: finding.problem,
      acceptance: [finding.fix, `Verify's ${finding.check} check passes against staging`],
      verify: finding.verify || 'pnpm factory:check',
      likelyFiles: finding.files.slice(0, 5),
      spec: 'spec/SPEC.md',
      dependsOn: [],
      risk: finding.risk,
      riskReason: `found by Verify's ${finding.check} check`,
      areas: [finding.area],
    },
    new Map(),
  );
  const [first, ...rest] = body.split('\n');
  return {
    key,
    title: finding.title,
    body: [
      first,
      `<!-- factory:found-in-verify loop=${loop} check=${finding.check} -->`,
      ...rest,
    ].join('\n'),
    labels: [
      'factory:task',
      'factory:ready',
      'factory:found-in-verify',
      `risk:${finding.risk}`,
      `area:${finding.area}`,
    ],
  };
}

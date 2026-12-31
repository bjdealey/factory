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
 * @property {'web' | 'api' | 'mobile' | 'extension' | 'shared'} area
 * @property {string} verify
 * @property {string[]} files
 *
 * @typedef {object} VerifyResult
 * @property {'pass' | 'fail' | 'incomplete'} status
 * @property {string[]} missing
 * @property {Finding[]} blocking
 * @property {number} loop
 * @property {string} [platform]
 * @property {{ version: string, pr: number, notes: string[] } | null} release
 * @property {boolean} [releaseReady]
 *
 * @typedef {object} Decision
 * @property {'release' | 'fix' | 'blocked'} next
 * @property {number} loop the loop the filed issues belong to
 * @property {string} reason
 * @property {Finding[]} file findings to file as issues for Build
 */

/**
 * How many fix loops this release has run: the highest loop marker on a found-in-verify issue
 * created since the latest of `since` (gate 1, and the previous release if there is one).
 * @param {{ body: string, createdAt: string }[]} issues
 * @param {(string | null)[]} since
 */
export function currentLoop(issues, since) {
  const from = Math.max(0, ...since.map((at) => (at ? Date.parse(at) : 0)));
  let loop = 0;
  for (const issue of issues) {
    if (Date.parse(issue.createdAt) < from) continue;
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
      return {
        next: 'blocked',
        loop,
        reason: `every check passed, but the release lead didn't prepare the version bump: run /factory:verify again`,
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

/** What a check ran against, for a platform without staging. @type {Record<string, string>} */
const WHERE = {
  mobile: 'in the mobile preview',
  extension: 'against the extension built from `develop`',
};

/**
 * The issue for a finding: the task-issue format, with a found-in-verify marker.
 * @param {Finding} finding
 * @param {number} loop
 * @param {number} index
 * @param {string} [platform]  mobile or extension, which have no staging
 */
export function findingIssue(finding, loop, index, platform) {
  // A finding several checks saw (the workflow merged them) names them all: e2e+observability.
  const ids = String(finding.check ?? 'verify').split('+');
  const checks =
    ids.length > 1
      ? `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]} checks`
      : `${ids[0]} check`;
  const key = `verify-l${loop}-${ids.join('-').slice(0, 40)}-${index + 1}`;
  const body = renderTaskIssue(
    {
      key,
      title: finding.title,
      goal: finding.problem,
      acceptance: [
        finding.fix,
        `Verify's ${checks} ${ids.length > 1 ? 'pass' : 'passes'} ${WHERE[platform ?? ''] ?? 'against staging'}`,
      ],
      verify: finding.verify || 'pnpm factory:check',
      likelyFiles: finding.files.slice(0, 5),
      spec: 'spec/SPEC.md',
      dependsOn: [],
      risk: finding.risk,
      riskReason: `found by Verify's ${checks}`,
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

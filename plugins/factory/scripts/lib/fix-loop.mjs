// @ts-check
// Verify's fix loop (SPEC-verify, Phase B): what happens after the checks, and how many loops
// have run. Pure. A loop is one round of found-in-verify issues built and verified again; the
// loop number is read back from the issues' markers, so it survives a closed session.
import { harmlessText } from './public-text.mjs';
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
 * @property {(import('./design.mjs').Control & { note: string })[]} [controls] the drawn controls that failed for this
 *   reason, each with what the tester saw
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
 * What failed on the drawn screens, in the owner's words: what it should do, on which screen, and what it does. It goes in a
 * shell command and in the ledger, so without quotes and signs that a shell reads.
 * @param {Finding[]} findings
 */
function failedControls(findings) {
  const controls = new Map(findings.flatMap((f) => (f.controls ?? []).map((c) => [c.control, c])));
  return [...controls.values()]
    .map(
      ({ control, screen, does, note }) =>
        `'${does}' on the screen ${screen} (${control})${note ? `: ${note}` : ''}`,
    )
    .join('; ')
    .replace(/["`]/g, "'")
    .replace(/[$\\]/g, '')
    .replace(/\s+/g, ' ');
}

/** Whether what remains after the last fix loop is something drawn, which the owner can also drop. @param {any} result @param {number} loop */
export const isStuckOnControl = (result, loop) =>
  result?.status === 'fail' &&
  loop >= MAX_LOOPS &&
  result.blocking.some((/** @type {Finding} */ f) => f.controls?.length);

/**
 * What to do with a Verify result.
 * @param {VerifyResult | null} result
 * @param {number} loop fix loops already run
 * @param {number} [maxLoops]
 * @param {{ url: string } | null} [releasePr] the open one, where the owner can drop something drawn
 * @returns {Decision}
 */
export function decide(result, loop, maxLoops = MAX_LOOPS, releasePr = null) {
  if (!result || result.status === 'incomplete') {
    const missing = result?.missing?.join(', ') || 'every';
    const failed = failedControls(result?.blocking ?? []);
    return {
      next: 'blocked',
      loop,
      reason: `the ${missing} check(s) didn't finish: run /factory:verify again${failed ? `. This already failed: ${failed}` : ''}`,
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
    const stuck = result.blocking.filter((f) => f.controls?.length);
    if (stuck.length) {
      const others = result.blocking.filter((f) => !f.controls?.length);
      const drop = releasePr
        ? `To go without it, say so in a comment on the release PR, ${releasePr.url}, and then run /factory:verify.`
        : "It can't be dropped yet, as that takes a comment on the release PR, and none is open.";
      return {
        next: 'blocked',
        loop,
        reason: `Something that you approved in the design still doesn't work after ${maxLoops} fix loops: ${failedControls(stuck)}. ${drop} Or say here what it should do instead, or run /factory:verify to have it tried again.${others.length ? ` Also still blocking: ${others.map((f) => f.title).join('; ')}.` : ''}`,
        file: [],
      };
    }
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
      goal: [
        finding.controls?.length ? harmlessText(finding.problem) : finding.problem,
        ...(finding.controls?.length
          ? [
              '',
              'What the approved design promises, and has to work:',
              ...finding.controls.map(
                (c) => `- ${c.control}, on the screen ${c.screen}: ${harmlessText(c.does)}`,
              ),
            ]
          : []),
      ].join('\n'),
      acceptance: [
        finding.controls?.length ? harmlessText(finding.fix) : finding.fix,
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

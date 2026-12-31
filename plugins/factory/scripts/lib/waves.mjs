// @ts-check
// The wave planner (SPEC-build, "Order of work"): which issues can be built together, and in what
// order. Pure functions with no imports, because workflows/build.js inlines this file (a workflow
// script can't import modules): edit it here, then run `npm run workflows`.

/**
 * @typedef {object} BuildIssue
 * @property {number} number
 * @property {number[]} dependsOn
 */

/**
 * Groups issues into waves: each issue's dependencies are done, or in an earlier wave.
 * Dependencies outside the list count as met when they're in `done`. An issue whose dependency
 * is blocked (in `blocked`, listed or not), skipped, or neither done nor listed can't be built,
 * so it's skipped with the reason. A cycle is returned, not built.
 * @param {BuildIssue[]} issues
 * @param {{ done?: number[], blocked?: number[] }} [state]
 * @returns {{ waves: number[][], skipped: { number: number, reason: string }[], cycle: number[] | null }}
 */
export function planWaves(issues, { done = [], blocked = [] } = {}) {
  const byNumber = new Map(issues.map((i) => [i.number, i]));
  const cycle = findCycle(issues, byNumber);
  if (cycle) return { waves: [], skipped: [], cycle };

  const finished = new Set(done);
  const stuck = new Set(blocked);
  /** @type {Map<number, string>} */
  const skip = new Map();
  for (const n of blocked) if (byNumber.has(n)) skip.set(n, 'blocked');

  /** @type {Map<number, number>} */
  const wave = new Map();
  /** @param {number} n @returns {number} -1 when the issue can't be built */
  const place = (n) => {
    const known = wave.get(n);
    if (known !== undefined) return known;
    if (skip.has(n)) return -1;
    const issue = /** @type {BuildIssue} */ (byNumber.get(n));
    let level = 0;
    for (const dep of issue.dependsOn) {
      if (finished.has(dep)) continue;
      if (!byNumber.has(dep)) {
        skip.set(
          n,
          stuck.has(dep)
            ? `depends on #${dep}, which is blocked`
            : `depends on #${dep}, which isn't done or ready to build`,
        );
        return -1;
      }
      const depLevel = place(dep);
      if (depLevel < 0) {
        skip.set(
          n,
          `depends on #${dep}, which is ${skip.get(dep) === 'blocked' ? 'blocked' : 'skipped'}`,
        );
        return -1;
      }
      level = Math.max(level, depLevel + 1);
    }
    wave.set(n, level);
    return level;
  };
  for (const issue of issues) place(issue.number);

  /** @type {number[][]} */
  const waves = [];
  for (const issue of issues) {
    const level = wave.get(issue.number);
    if (level === undefined) continue;
    (waves[level] ??= []).push(issue.number);
  }
  const skipped = issues
    .filter((i) => skip.has(i.number) && skip.get(i.number) !== 'blocked')
    .map((i) => ({ number: i.number, reason: /** @type {string} */ (skip.get(i.number)) }));
  return { waves: waves.filter(Boolean), skipped, cycle: null };
}

/**
 * The fewest agent calls one issue takes: implement (unless its PR is open), one review by each
 * of its reviewers, one CI and merge, and one to record a block. The workflow starts no issue it
 * can't afford this for, and build-plan.mjs starts no run that couldn't afford any.
 * @param {{ risk: string, areas: string[], pr?: number }} issue
 */
export function leastCalls({ risk, areas, pr }) {
  const hasScreens = ['web', 'mobile', 'extension'].some((area) => areas.includes(area));
  const reviewers = risk === 'low' ? 1 : risk === 'medium' ? 2 : hasScreens ? 4 : 3;
  return (pr ? 0 : 1) + reviewers + 2;
}

/**
 * Every issue that depends on `number`, directly or through others, in list order.
 * @param {BuildIssue[]} issues
 * @param {number} number
 * @returns {number[]}
 */
export function dependentsOf(issues, number) {
  const found = new Set([number]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const issue of issues) {
      if (!found.has(issue.number) && issue.dependsOn.some((d) => found.has(d))) {
        found.add(issue.number);
        grew = true;
      }
    }
  }
  return issues.map((i) => i.number).filter((n) => n !== number && found.has(n));
}

/**
 * @param {BuildIssue[]} issues
 * @param {Map<number, BuildIssue>} byNumber
 * @returns {number[] | null} the issue numbers around one cycle, first repeated at the end
 */
function findCycle(issues, byNumber) {
  /** @type {Map<number, number>} 1 visiting, 2 done */
  const state = new Map();
  /** @type {number[]} */
  const stack = [];
  /** @param {number} n @returns {number[] | null} */
  const visit = (n) => {
    state.set(n, 1);
    stack.push(n);
    for (const dep of byNumber.get(n)?.dependsOn ?? []) {
      if (!byNumber.has(dep)) continue;
      if (state.get(dep) === 1) return [...stack.slice(stack.indexOf(dep)), dep];
      if (!state.has(dep)) {
        const found = visit(dep);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(n, 2);
    return null;
  };
  for (const issue of issues) {
    if (!state.has(issue.number)) {
      const found = visit(issue.number);
      if (found) return found;
    }
  }
  return null;
}

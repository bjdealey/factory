#!/usr/bin/env node
// @ts-check
// Define step 10 (SPEC-define): estimates what building a plan costs, in agent calls and as a
// share of a week's allowance, against the 30% cap per build-out. When the plan is over the cap
// it proposes cuts, so the skill can put them to you while Define is still interactive.
// Given the cycle and its issue numbers, it also writes the approval file: merging the spec PR
// approves the most agent calls Build may use for those issues.
//
// The numbers are starting estimates. Task T52 calibrates them from the pilot's real runs
// (the ledger records every run's agent calls).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { approvalPath, buildCeiling, checkApproval } from './lib/cycle.mjs';
import { checkPlan } from './lib/task-issue.mjs';

/** @typedef {import('./lib/task-issue.mjs').PlannedIssue} PlannedIssue */

export const ESTIMATES = {
  calibrated: false,
  /** A week's allowance in agent calls: 30% of it covers one Build run, Define and Verify. */
  weeklyAgentCalls: 630,
  cap: 0.3,
  define: 10,
  verify: 20,
  /** Implement, the review panel for the risk level, fixes and CI (SPEC-build). */
  perIssue: { low: 3, medium: 5, high: 8 },
  /** A Build run's limit for a spec PR from before 0.11.0, which approved no number. */
  maxAgentCalls: 160,
};

const USAGE = `usage: node budget.mjs --plan <plan.json> [--cycle <slug> --issues <n,n,...>]
  --cycle, --issues  write spec/cycles/<slug>/approval.json in the current folder: the plan's
                     issue numbers, and the most agent calls Build may use for them
  Prints JSON: {issues, calls, share, cap, over, buildBudget, shareAtMost, cuts, markdown},
  and approval, the file it wrote.
exit codes: 0 estimated (read "over"), 1 the plan or the issue numbers are wrong, 2 bad usage`;

/**
 * @param {PlannedIssue[]} issues
 * @param {typeof ESTIMATES} e
 */
const buildCalls = (issues, e) => issues.reduce((sum, i) => sum + e.perIssue[i.risk], 0);

/**
 * Issues to drop until the estimate fits the cap: each time, one that no remaining issue
 * depends on, the most expensive first, then the latest in the plan.
 * @param {PlannedIssue[]} issues
 * @param {typeof ESTIMATES} e
 */
function proposeCuts(issues, e) {
  const limit = e.cap * e.weeklyAgentCalls;
  let left = [...issues];
  /** @type {PlannedIssue[]} */
  const cuts = [];
  while (e.define + e.verify + buildCalls(left, e) > limit) {
    const needed = new Set(left.flatMap((i) => i.dependsOn));
    const leaves = left.filter((i) => !needed.has(i.key));
    const pick = leaves.reduce(
      (best, i) => (!best || e.perIssue[i.risk] >= e.perIssue[best.risk] ? i : best),
      /** @type {PlannedIssue | undefined} */ (undefined),
    );
    if (!pick) break;
    cuts.push(pick);
    left = left.filter((i) => i !== pick);
  }
  return { cuts, left };
}

/** @param {number} share */
const percent = (share) => `${Math.round(share * 100)}%`;

/**
 * @param {PlannedIssue[]} issues  a checked plan's issues
 * @param {typeof ESTIMATES} [e]
 */
export function estimate(issues, e = ESTIMATES) {
  const count = (/** @type {string} */ risk) => issues.filter((i) => i.risk === risk).length;
  const build = buildCalls(issues, e);
  const total = e.define + build + e.verify;
  const share = total / e.weeklyAgentCalls;
  const over = share > e.cap;
  const buildBudget = buildCeiling(build);
  const atMost = (e.define + buildBudget + e.verify) / e.weeklyAgentCalls;
  const { cuts, left } = over ? proposeCuts(issues, e) : { cuts: [], left: issues };
  const afterCuts = (e.define + buildCalls(left, e) + e.verify) / e.weeklyAgentCalls;

  const lines = [
    `- **≈ ${total} agent calls**: ${issues.length} issues (${count('low')} low, ${count('medium')} medium, ${count('high')} high) ≈ ${build} for Build, plus about ${e.define} for Define and ${e.verify} for Verify.`,
    `- **≈ ${percent(share)} of a week's allowance**, against the ${percent(e.cap)} cap.`,
    `- **Merging approves at most ${buildBudget} agent calls for Build**, fixes from Verify included. If it used them all, that would be ≈ ${percent(atMost)} of a week's allowance.`,
  ];
  if (over) {
    lines.push(
      cuts.length
        ? `- **Over the cap.** Leaving out ${cuts.map((c) => `\`${c.key}\``).join(', ')} (nothing else depends on them) brings it to ≈ ${percent(afterCuts)}.`
        : '- **Over the cap**, and no issue can be left out without breaking another.',
    );
  }
  if (!e.calibrated) lines.push('- Starting estimates: the pilot calibrates them.');

  return {
    issues: {
      total: issues.length,
      low: count('low'),
      medium: count('medium'),
      high: count('high'),
    },
    calls: { define: e.define, build, verify: e.verify, total },
    share: Math.round(share * 1000) / 1000,
    cap: e.cap,
    over,
    buildBudget,
    shareAtMost: Math.round(atMost * 1000) / 1000,
    calibrated: e.calibrated,
    cuts: cuts.map((c) => ({
      key: c.key,
      title: c.title,
      risk: c.risk,
      calls: e.perIssue[c.risk],
    })),
    shareAfterCuts: over ? Math.round(afterCuts * 1000) / 1000 : null,
    markdown: lines.join('\n'),
  };
}

/** @param {string[]} argv */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        plan: { type: 'string' },
        cycle: { type: 'string' },
        issues: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  if (values.help || !values.plan) {
    process.stderr.write(`${values.help ? '' : '--plan is required\n'}${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  if ((values.cycle === undefined) !== (values.issues === undefined)) {
    process.stderr.write(`--cycle and --issues go together\n${USAGE}\n`);
    return 2;
  }
  let plan;
  try {
    plan = JSON.parse(readFileSync(values.plan, 'utf8'));
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ ok: false, problems: [`can't read the plan: ${/** @type {Error} */ (err).message}`] })}\n`,
    );
    return 1;
  }
  const checked = checkPlan(plan);
  if (!checked.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, problems: checked.problems }, null, 2)}\n`);
    return 1;
  }
  const result = estimate(checked.ordered);
  /** @type {{ approval?: string }} */
  const wrote = {};
  if (values.cycle !== undefined && values.issues !== undefined) {
    const issues = values.issues
      .split(',')
      .map((n) => (/^\s*#?\d+\s*$/.test(n) ? Number(n.replace('#', '')) : NaN));
    const { cycle } = values;
    try {
      const approval = checkApproval({ cycle, issues, buildBudget: result.buildBudget }, cycle);
      if (issues.length !== checked.ordered.length) {
        throw new Error(
          `the plan has ${checked.ordered.length} issues, but --issues has ${issues.length}`,
        );
      }
      wrote.approval = approvalPath(cycle);
      mkdirSync(dirname(wrote.approval), { recursive: true });
      writeFileSync(wrote.approval, `${JSON.stringify(approval, null, 2)}\n`);
    } catch (err) {
      const problems = [/** @type {Error} */ (err).message];
      process.stdout.write(`${JSON.stringify({ ok: false, problems }, null, 2)}\n`);
      return 1;
    }
  }
  process.stdout.write(`${JSON.stringify({ ok: true, ...result, ...wrote }, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

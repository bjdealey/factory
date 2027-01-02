#!/usr/bin/env node
// @ts-check
// Define step 10 (SPEC-define): estimates what building a plan costs, in agent calls and as a
// share of a week's allowance, against the 30% cap per build-out. When the plan is over the cap
// it proposes cuts, so the skill can put them to you while Define is still interactive.
// Given the cycle and its issue numbers, it also writes the approval file: merging the spec PR
// approves the most agent calls Build may use for those issues, and the tests that each may remove.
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

const USAGE = `usage: node budget.mjs --plan <plan.json> [--cycle <slug> --issues <key=n,key=n,...>]
  --cycle, --issues  write spec/cycles/<slug>/approval.json in the current folder: the plan's
                     issue numbers, the most agent calls Build may use for them, and the tests
                     that each removes. Numbers without keys do when the plan removes none
  Prints JSON: {issues, calls, share, cap, over, buildBudget, shareAtMost, cuts, markdown},
  and approval, the file it wrote, with removes, the spec PR's list of the tests that go.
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

/**
 * The number of each planned issue, from --issues. Throws unless each has exactly one.
 * @param {{ key?: string, number: number }[]} given
 * @param {PlannedIssue[]} planned
 * @returns {Map<string, number> | null} null when only numbers were given, which don't say whose they are
 */
function numbersByKey(given, planned) {
  if (given.every(({ key }) => key === undefined)) return null;
  /** @type {Map<string, number>} */
  const numbers = new Map();
  for (const { key, number } of given) {
    if (key === undefined)
      throw new Error('--issues must give every number with its key, such as a=12, or none');
    if (!planned.some((i) => i.key === key))
      throw new Error(`--issues has "${key}", which isn't in the plan`);
    if (numbers.has(key)) throw new Error(`--issues has "${key}" twice`);
    numbers.set(key, number);
  }
  for (const { key } of planned)
    if (!numbers.has(key)) throw new Error(`--issues has no number for "${key}"`);
  return numbers;
}

/**
 * The plan's removals with each issue's number.
 * @param {PlannedIssue[]} issues
 * @param {Map<string, number> | null} numbers
 */
const numberedRemovals = (issues, numbers) =>
  issues
    .filter((i) => i.removesTests?.length)
    .map(({ key, removesTests = [] }) => {
      const number = numbers?.get(key);
      if (number === undefined)
        throw new Error(
          numbers
            ? `there is no number for "${key}", which removes tests`
            : `"${key}" removes tests, so --issues must say which number is whose: ${issues[0].key}=12,…`,
        );
      return { number, removesTests };
    });

/** In a table, a | ends the cell, also inside code. @param {string} text */
const cell = (text) => text.replaceAll('|', '\\|');

/** Text as it's written, whatever it holds: code is no Markdown, no HTML and no mention. @param {string} text */
function code(text) {
  const ticks = text.match(/`+/g) ?? [];
  const fence = '`'.repeat(Math.max(0, ...ticks.map((t) => t.length)) + 1);
  const space = ticks.length ? ' ' : '';
  return cell(`${fence}${space}${text}${space}${fence}`);
}

/** Prose that stays prose: no markup, and no @name or #number that GitHub acts on. @param {string} text */
const prose = (text) =>
  cell(text.replace(/[\\`*_[\]<>~&]/g, '\\$&').replace(/[@#](?=\w)/g, '$&&#8203;'));

/**
 * The spec PR's list of the tests that merging lets Build remove, or '' when there are none.
 * @param {PlannedIssue[]} issues
 * @param {Map<string, number> | null} numbers  by key
 */
export function removalsPart(issues, numbers) {
  const removals = numberedRemovals(issues, numbers);
  if (!removals.length) return '';
  return [
    '## Tests this removes',
    'Tests are the automatic checks that what already works keeps working. Merging this PR lets Build take away the ones below, in whole or in part, each only for the issue beside it. It may remove no others. If one should stay, say so in a comment before you merge.',
    '',
    '| Issue | Test | File | Why it goes |',
    '|---|---|---|---|',
    ...removals.flatMap(({ number, removesTests }) =>
      removesTests.map(
        ({ file, test, why }) =>
          `| #${number} | ${test === null ? 'the whole file' : code(test)} | ${code(file)} | ${prose(why)} |`,
      ),
    ),
  ].join('\n');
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
  /** @type {{ approval?: string, removes?: string }} */
  const wrote = {};
  if (values.cycle !== undefined && values.issues !== undefined) {
    const given = values.issues.split(',').map((text) => {
      const [, key, n] = /^\s*(?:([^\s=]+)=)?#?(\d+)\s*$/.exec(text) ?? [];
      return { key, number: n === undefined ? NaN : Number(n) };
    });
    const issues = given.map(({ number }) => number);
    const { cycle } = values;
    try {
      const approved = { cycle, issues, buildBudget: result.buildBudget };
      checkApproval(approved, cycle);
      const numbers = numbersByKey(given, checked.ordered);
      if (issues.length !== checked.ordered.length) {
        throw new Error(
          `the plan has ${checked.ordered.length} issues, but --issues has ${issues.length}`,
        );
      }
      const removals = numberedRemovals(checked.ordered, numbers).map(
        ({ number, removesTests }) => [
          number,
          removesTests.map(({ file, test }) => ({ file, test })),
        ],
      );
      const approval = checkApproval(
        { ...approved, ...(removals.length ? { removals: Object.fromEntries(removals) } : {}) },
        cycle,
      );
      if (removals.length) wrote.removes = removalsPart(checked.ordered, numbers);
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

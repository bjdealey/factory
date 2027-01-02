#!/usr/bin/env node
// @ts-check
// Define step 9 (SPEC-define): turns the planner's plan JSON into GitHub issues. It checks the
// plan first (schema, known dependencies, no cycles, at most 5 likely files per issue, nothing
// that Build may not do) and creates nothing if any check fails. Run it in the product's folder:
// the screens and the tests that a plan names are looked up there. Issues are created in
// dependency order, so each body can name its dependencies by number, and labelled
// factory:task + factory:planned + risk + area.
//
// Safe to run again after a failure: an open factory:planned issue whose marker carries the
// same key and cycle is reused, not duplicated. Each issue is recorded in the ledger as `planned`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { FIRST_CYCLE, isSlug } from './lib/cycle.mjs';
import { GitHubUnavailableError, ghJson, ghRun } from './lib/gh.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';
import { checkPlan, renderTaskIssue, taskCycle, taskKey, taskLabels } from './lib/task-issue.mjs';

/** @typedef {import('./lib/task-issue.mjs').PlannedIssue} PlannedIssue */

const USAGE = `usage: node create-issues.mjs --plan <plan.json> [--cycle <slug>] [--repo <owner/name>] [--check]
  --cycle   the feature's slug (default v1, the product's first cycle)
  --check   only check the plan; create nothing
  Prints JSON: {ok, issues: [{key, number, url, title, risk, dependsOn, created}], table, numbers}.
  numbers is what budget.mjs takes as --issues.
exit codes: 0 done, 1 plan rejected or creation stopped (run again to finish), 2 bad usage,
            4 GitHub unreachable`;

/**
 * @typedef {object} Created
 * @property {string} key
 * @property {number} number
 * @property {string} url
 * @property {string} title
 * @property {string} risk
 * @property {number[]} dependsOn
 * @property {boolean} created  false when an existing issue was reused
 */

/** @param {unknown} value */
const printJson = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
/** @param {string} text */
const tell = (text) => process.stderr.write(`${text}\n`);

/**
 * The open factory:planned issues already carrying this cycle's task marker, by key.
 * @param {string | undefined} repo
 * @param {string} cycle
 * @returns {Map<string, { number: number, url: string }>}
 */
function existingIssues(repo, cycle) {
  /** @type {{ number: number, url: string, body: string }[]} */
  const issues = ghJson([
    'issue',
    'list',
    ...(repo ? ['--repo', repo] : []),
    '--state',
    'open',
    '--label',
    'factory:planned',
    '--limit',
    '500',
    '--json',
    'number,url,body',
  ]);
  /** @type {Map<string, { number: number, url: string }>} */
  const byKey = new Map();
  for (const issue of issues) {
    const key = taskKey(issue.body ?? '');
    if (key && taskCycle(issue.body) === cycle && !byKey.has(key))
      byKey.set(key, { number: issue.number, url: issue.url });
  }
  return byKey;
}

/**
 * @param {PlannedIssue} issue
 * @param {string} body
 * @param {string | undefined} repo
 * @returns {{ number: number, url: string }}
 */
function createIssue(issue, body, repo) {
  const out = ghRun(
    [
      'issue',
      'create',
      ...(repo ? ['--repo', repo] : []),
      '--title',
      issue.title,
      '--body-file',
      '-',
      ...taskLabels(issue).flatMap((label) => ['--label', label]),
    ],
    { input: body },
  );
  const url = out.trim().split('\n').pop() ?? '';
  const number = Number(/\/issues\/(\d+)$/.exec(url)?.[1]);
  if (!Number.isInteger(number) || number < 1) {
    throw new GitHubUnavailableError(`\`gh issue create\` didn't print an issue URL: ${url}`);
  }
  return { number, url };
}

/**
 * Records an issue as planned in the ledger, if this repo has one. Returns a warning instead of
 * failing: GitHub is the source of truth and `ledger rebuild` restores the ledger from it.
 * @param {number} number
 * @returns {string | null}
 */
function recordInLedger(number) {
  if (!existsSync(join(resolveFactoryDir(), 'ledger.json'))) return null;
  const ledger = join(dirname(fileURLToPath(import.meta.url)), 'ledger.mjs');
  const result = spawnSync(process.execPath, [ledger, 'issue', String(number), 'planned'], {
    encoding: 'utf8',
  });
  if (result.status === 0) return null;
  return `the ledger wasn't updated for #${number} (${(result.stderr || '').trim().split('\n')[0]}); run \`ledger rebuild\` later`;
}

/**
 * The issue table for the spec PR body (SPEC-define, "Spec PR format").
 * @param {Created[]} rows
 */
export function issueTable(rows) {
  const escape = (/** @type {string} */ s) => s.replace(/\|/g, '\\|');
  return [
    '| # | Title | Risk | Depends on |',
    '|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| #${r.number} | ${escape(r.title)} | ${r.risk} | ${r.dependsOn.length ? r.dependsOn.map((n) => `#${n}`).join(', ') : 'none'} |`,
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
        repo: { type: 'string' },
        check: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    tell(`${/** @type {Error} */ (err).message}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    tell(USAGE);
    return 0;
  }
  if (!values.plan) {
    tell(`--plan is required\n${USAGE}`);
    return 2;
  }
  if (values.repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(values.repo)) {
    tell(`--repo must look like owner/name\n${USAGE}`);
    return 2;
  }

  if (values.cycle !== undefined && !isSlug(values.cycle)) {
    tell(`--cycle must be lowercase words joined by hyphens, at most 50 characters\n${USAGE}`);
    return 2;
  }

  /** @type {unknown} */
  let plan;
  try {
    plan = JSON.parse(readFileSync(values.plan, 'utf8'));
  } catch (err) {
    printJson({
      ok: false,
      problems: [`can't read the plan: ${/** @type {Error} */ (err).message}`],
    });
    return 1;
  }
  const checked = checkPlan(plan);
  if (!checked.ok) {
    printJson({ ok: false, problems: checked.problems });
    tell(
      `The plan was rejected; nothing was created:\n${checked.problems.map((p) => `- ${p}`).join('\n')}`,
    );
    return 1;
  }
  if (values.check) {
    printJson({ ok: true, order: checked.ordered.map((i) => i.key) });
    return 0;
  }

  const repo = values.repo;
  /** @type {Created[]} */
  const done = [];
  /** @type {string[]} */
  const warnings = [];
  /** @type {Map<string, number>} */
  const numbers = new Map();
  try {
    const existing = existingIssues(repo, values.cycle ?? FIRST_CYCLE);
    for (const issue of checked.ordered) {
      const found = existing.get(issue.key);
      const made = found ?? createIssue(issue, renderTaskIssue(issue, numbers, values.cycle), repo);
      numbers.set(issue.key, made.number);
      done.push({
        key: issue.key,
        number: made.number,
        url: made.url,
        title: issue.title,
        risk: issue.risk,
        dependsOn: issue.dependsOn.map((k) => /** @type {number} */ (numbers.get(k))),
        created: !found,
      });
      const warning = recordInLedger(made.number);
      if (warning) warnings.push(warning);
    }
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    printJson({
      ok: false,
      error: err.message,
      issues: done,
      remaining: checked.ordered.slice(done.length).map((i) => i.key),
      next: 'Run the same command again: issues already created are reused, not duplicated.',
    });
    tell(`Stopped after ${done.length} of ${checked.ordered.length} issues: ${err.message}`);
    return done.length === 0 ? 4 : 1;
  }
  const keyed = done.map(({ key, number }) => `${key}=${number}`).join(',');
  printJson({ ok: true, issues: done, table: issueTable(done), numbers: keyed, warnings });
  tell(
    `${done.filter((d) => d.created).length} issues created, ${done.filter((d) => !d.created).length} reused.`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

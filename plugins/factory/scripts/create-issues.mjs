#!/usr/bin/env node
// @ts-check
// Define step 9 (SPEC-define): turns the planner's plan JSON into GitHub issues. It checks the
// plan first (schema, known dependencies, no cycles, at most 5 likely files per issue, nothing
// that Build may not do, every screen that this cycle draws or changes in an issue) and creates nothing if any check fails. Run it in the product's folder:
// the screens and the tests that a plan names are looked up there. Issues are created in
// dependency order, so each body can name its dependencies by number, and labelled
// factory:task + factory:planned + risk + area.
//
// Safe to run again after a failure: an open factory:planned issue whose marker carries the
// same key and cycle is reused, not duplicated. If the plan changed since, its text and its risk and area labels are
// brought in line, unless Build may have begun it. Each issue is recorded in the ledger as `planned`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { FIRST_CYCLE, isSlug } from './lib/cycle.mjs';
import { checkScreens } from './lib/design-changes.mjs';
import { GitHubUnavailableError, ghJson, ghRun } from './lib/gh.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';
import { redactRailwayUrls } from './lib/public-text.mjs';
import { checkPlan, renderTaskIssue, taskCycle, taskKey, taskLabels } from './lib/task-issue.mjs';

/** @typedef {import('./lib/task-issue.mjs').PlannedIssue} PlannedIssue */

const USAGE = `usage: node create-issues.mjs --plan <plan.json> [--cycle <slug>] [--repo <owner/name>] [--check]
  --cycle   the feature's slug (default v1, the product's first cycle)
  --check   only check the plan; create nothing. Prints {ok, order}, and warnings if there are any
  Prints JSON: {ok, issues: [{key, number, url, title, risk, dependsOn, created, updated}], table, numbers, warnings}.
  numbers is what budget.mjs takes as --issues. warnings says what to look at, such as text of an issue that was replaced.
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
 * @property {boolean} updated  true when a reused issue was changed to what the plan says now
 */
/** @typedef {{ title: string, body: string, labels: { name: string }[] }} IssueText */

/** @param {unknown} value */
const printJson = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
/** @param {string} text */
const tell = (text) => process.stderr.write(`${text}\n`);

/**
 * The open factory:planned issues already carrying this cycle's task marker, by key.
 * @param {string | undefined} repo
 * @param {string} cycle
 * @returns {Map<string, IssueText & { number: number, url: string }>}
 */
function existingIssues(repo, cycle) {
  /** @type {(IssueText & { number: number, url: string })[]} */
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
    'number,url,title,body,labels',
  ]);
  /** @type {Map<string, IssueText & { number: number, url: string }>} */
  const byKey = new Map();
  for (const issue of issues) {
    const key = taskKey(issue.body ?? '');
    if (key && taskCycle(issue.body) === cycle && !byKey.has(key)) byKey.set(key, issue);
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

const linesOf = (/** @type {string} */ text) => text.replaceAll('\r\n', '\n').trimEnd().split('\n');

/**
 * What has to change for an issue to say what the plan says, or null. Other labels are left alone.
 * @param {PlannedIssue} issue @param {string} body the plan's @param {IssueText} now
 */
function difference(issue, body, now) {
  // As it goes out: gh.mjs swaps these addresses in whatever it sends.
  const wanted = linesOf(redactRailwayUrls(body));
  const had = linesOf(now.body ?? '');
  const labels = taskLabels(issue);
  const names = now.labels.map(({ name }) => name);
  const add = labels.filter((name) => !names.includes(name));
  const remove = names.filter((name) => /^(?:risk|area):/.test(name) && !labels.includes(name));
  const same = wanted.join('\n') === had.join('\n') && now.title === redactRailwayUrls(issue.title);
  if (same && !add.length && !remove.length) return null;
  return { add, remove, replaced: had.filter((line) => line.trim() && !wanted.includes(line)) };
}

/**
 * Brings an issue that an earlier run made in line with the plan. Warnings come before the change, so that text which
 * a person added is named even if the change then fails halfway.
 * @param {PlannedIssue} issue @param {string} body
 * @param {IssueText & { number: number }} found @param {string | undefined} repo
 * @param {string[]} warnings
 * @returns {boolean} whether it was changed
 */
function updateIssue(issue, body, found, repo, warnings) {
  if (!difference(issue, body, found)) return false;
  const number = String(found.number);
  const where = repo ? ['--repo', repo] : [];
  // Read again: the spec PR can have merged since the list was read, and Build takes it from there.
  /** @type {IssueText & { state: string }} */
  const now = ghJson(['issue', 'view', number, ...where, '--json', 'state,title,body,labels']);
  const change = difference(issue, body, now);
  if (!change) return false;
  const has = (/** @type {string} */ name) => now.labels.some((label) => label.name === name);
  const begun = ['factory:ready', 'factory:in-progress', 'factory:blocked'].some(has);
  if (now.state.toUpperCase() !== 'OPEN' || begun || !has('factory:planned')) {
    warnings.push(
      `#${number} isn't what the plan says now, and wasn't changed: it's closed, or Build may have begun it`,
    );
    return false;
  }
  if (change.replaced.length)
    warnings.push(
      `#${number} was changed to what the plan says now. These lines of it are gone: ${change.replaced.map((line) => JSON.stringify(line.trim())).join(', ')}. If a person added one, put it in the plan and run this again`,
    );
  ghRun(
    [
      'issue',
      'edit',
      number,
      ...where,
      '--title',
      issue.title,
      '--body-file',
      '-',
      ...change.add.flatMap((label) => ['--add-label', label]),
      ...change.remove.flatMap((label) => ['--remove-label', label]),
    ],
    { input: body },
  );
  return true;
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
  const { problems, warnings } = checked.ok
    ? checkScreens(checked.ordered, process.cwd())
    : { problems: checked.problems, warnings: [] };
  if (!checked.ok || problems.length) {
    printJson({ ok: false, problems });
    tell(
      `The plan was rejected; nothing was created:\n${problems.map((p) => `- ${p}`).join('\n')}`,
    );
    return 1;
  }
  if (values.check) {
    const order = checked.ordered.map((i) => i.key);
    printJson({ ok: true, order, ...(warnings.length ? { warnings } : {}) });
    return 0;
  }

  const repo = values.repo;
  /** @type {Created[]} */
  const done = [];
  /** @type {Map<string, number>} */
  const numbers = new Map();
  try {
    const existing = existingIssues(repo, values.cycle ?? FIRST_CYCLE);
    for (const issue of checked.ordered) {
      const found = existing.get(issue.key);
      const body = renderTaskIssue(issue, numbers, values.cycle);
      const updated = found ? updateIssue(issue, body, found, repo, warnings) : false;
      const made = found ?? createIssue(issue, body, repo);
      numbers.set(issue.key, made.number);
      done.push({
        key: issue.key,
        number: made.number,
        url: made.url,
        title: issue.title,
        risk: issue.risk,
        dependsOn: issue.dependsOn.map((k) => /** @type {number} */ (numbers.get(k))),
        created: !found,
        updated,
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
      warnings,
      remaining: checked.ordered.slice(done.length).map((i) => i.key),
      next: 'Run the same command again: issues already created are reused, not duplicated.',
    });
    tell(`Stopped after ${done.length} of ${checked.ordered.length} issues: ${err.message}`);
    return done.length === 0 ? 4 : 1;
  }
  const keyed = done.map(({ key, number }) => `${key}=${number}`).join(',');
  printJson({ ok: true, issues: done, table: issueTable(done), numbers: keyed, warnings });
  tell(
    `${done.filter((d) => d.created).length} issues created, ${done.filter((d) => !d.created).length} reused, ${done.filter((d) => d.updated).length} of them updated.`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

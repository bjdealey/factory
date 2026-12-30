#!/usr/bin/env node
// @ts-check
// After gate 1 (SPEC-define, "Gate 1 wait": Merged). It checks on GitHub that the spec PR the
// ledger names really is merged, because Build must never start on anything else. Then it
// relabels that PR's planned issues, the ones in its approval file, factory:ready, marks them ready in the ledger, and
// records gate 1 as passed, which moves the stage to build. Safe to run again.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ApprovalError, readApproval } from './lib/cycle.mjs';
import { GitHubUnavailableError, ghJson, ghRun } from './lib/gh.mjs';

const USAGE = `usage: node gate1-passed.mjs [--repo <owner/name>]
  Prints JSON: {ok, pr, ready: [issue numbers]}.
exit codes: 0 done, 1 the spec PR isn't merged, its approval file can't be used, or the ledger
has no spec PR, 4 GitHub unreachable`;
const LEDGER = join(dirname(fileURLToPath(import.meta.url)), 'ledger.mjs');

/** @param {string[]} args */
function ledger(args) {
  const result = spawnSync(process.execPath, [LEDGER, ...args], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(
      `ledger ${args[0]} failed: ${(result.stderr || result.stdout).trim().split('\n')[0]}`,
    );
  }
  return result.stdout.trim();
}

/** Whether anything was ever released. A draft wasn't. @param {string} repo */
const hasReleased = (repo) =>
  ghJson(['release', 'list', '--repo', repo, '--limit', '100', '--json', 'isDraft']).some(
    (/** @type {{ isDraft: boolean }} */ release) => !release.isDraft,
  );

/**
 * Approved issues that Build won't take, because someone changed them since the plan.
 * @param {number[]} approved @param {string[]} repoArgs
 */
function leftOut(approved, repoArgs) {
  /** @type {{ number: number, state: string, labels: { name: string }[] }[]} */
  const issues = ghJson([
    'issue',
    'list',
    ...repoArgs,
    '--state',
    'all',
    '--label',
    'factory:task',
    '--limit',
    '1000',
    '--json',
    'number,state,labels',
  ]);
  const taken = ['factory:ready', 'factory:in-progress', 'factory:blocked'];
  return approved.flatMap((number) => {
    const issue = issues.find((i) => i.number === number);
    if (!issue) return [{ number, why: 'no factory:task issue has this number' }];
    if (issue.state.toUpperCase() === 'CLOSED') return [];
    if (issue.labels.some((l) => taken.includes(l.name))) return [];
    return [{ number, why: 'it was neither factory:planned nor factory:ready' }];
  });
}

/** @param {unknown} value */
const printJson = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

/** @param {string[]} argv */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { repo: { type: 'string' }, help: { type: 'boolean', default: false } },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  if (values.help) {
    process.stderr.write(`${USAGE}\n`);
    return 0;
  }
  const repoArgs = values.repo ? ['--repo', values.repo] : [];

  let pr;
  try {
    pr = /** @type {{ pr?: number } | null} */ (
      JSON.parse(ledger(['get', '--field', 'gates.gate1']))
    )?.pr;
  } catch (err) {
    printJson({ ok: false, error: /** @type {Error} */ (err).message });
    return 1;
  }
  if (!pr) {
    printJson({
      ok: false,
      error: 'the ledger has no spec PR; open it first (/factory:start --continue)',
    });
    return 1;
  }

  try {
    /** @type {{ state: string, url: string }} */
    const view = ghJson(['pr', 'view', String(pr), ...repoArgs, '--json', 'state,url']);
    if (view.state !== 'MERGED') {
      printJson({
        ok: false,
        pr,
        error: `spec PR #${pr} is ${view.state.toLowerCase()}, not merged`,
      });
      return 1;
    }
    const repo = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(view.url)?.[1] ?? '';
    // Only what the owner approved: other planned issues are parked, and stay so (ADR 6).
    const approval = readApproval(pr, repo);
    if (!approval && hasReleased(repo)) {
      printJson({
        ok: false,
        pr,
        noApproval: true,
        error: `spec PR #${pr} has no approval file, so it doesn't say which issues to build, and this product has had a release. Run /factory:start --continue, which opens a spec PR with one`,
      });
      return 1;
    }
    /** @type {{ number: number }[]} */
    const planned = ghJson([
      'issue',
      'list',
      ...repoArgs,
      '--state',
      'open',
      '--label',
      'factory:planned',
      '--limit',
      '500',
      '--json',
      'number',
    ]);
    const ready = planned
      .map((i) => i.number)
      .filter((number) => !approval || approval.issues.includes(number))
      .sort((a, b) => a - b);
    for (const number of ready) {
      ghRun([
        'issue',
        'edit',
        String(number),
        ...repoArgs,
        '--remove-label',
        'factory:planned',
        '--add-label',
        'factory:ready',
      ]);
      ledger(['issue', String(number), 'ready']);
    }
    ledger(['gate', 'gate1', 'passed', '--pr', String(pr)]);
    const notReady = approval ? leftOut(approval.issues, repoArgs) : [];
    printJson({ ok: true, pr, ready, ...(notReady.length ? { notReady } : {}) });
    return 0;
  } catch (err) {
    const noApproval = err instanceof ApprovalError && err.missing;
    printJson({
      ...{ ok: false, pr, ...(noApproval ? { noApproval } : {}) },
      error: /** @type {Error} */ (err).message,
    });
    return err instanceof GitHubUnavailableError ? 4 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

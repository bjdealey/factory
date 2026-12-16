#!/usr/bin/env node
// @ts-check
// After gate 1 (SPEC-define, "Gate 1 wait": Merged). It checks on GitHub that the spec PR the
// ledger names really is merged, because Build must never start on anything else. Then it
// relabels the open factory:planned issues factory:ready, marks them ready in the ledger, and
// records gate 1 as passed, which moves the stage to build. Safe to run again.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GitHubUnavailableError, ghJson, ghRun } from './lib/gh.mjs';

const USAGE = `usage: node gate1-passed.mjs [--repo <owner/name>]
  Prints JSON: {ok, pr, ready: [issue numbers]}.
exit codes: 0 done, 1 the spec PR isn't merged or the ledger has none, 4 GitHub unreachable`;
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
    /** @type {{ state: string, mergedAt: string | null }} */
    const view = ghJson(['pr', 'view', String(pr), ...repoArgs, '--json', 'state,mergedAt']);
    if (view.state !== 'MERGED') {
      printJson({
        ok: false,
        pr,
        error: `spec PR #${pr} is ${view.state.toLowerCase()}, not merged`,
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
    const ready = planned.map((i) => i.number).sort((a, b) => a - b);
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
    printJson({ ok: true, pr, ready });
    return 0;
  } catch (err) {
    printJson({ ok: false, pr, error: /** @type {Error} */ (err).message });
    return err instanceof GitHubUnavailableError ? 4 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

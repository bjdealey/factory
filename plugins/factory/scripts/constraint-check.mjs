#!/usr/bin/env node
// @ts-check
// Runs the constraint check on a PR, a branch, or a diff file. Build's reviewers run it on every
// PR, and the merge step runs it again just before merging. Any finding is blocking.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GitHubUnavailableError, ghRun } from './lib/gh.mjs';
import { checkDiff } from './lib/constraint-check.mjs';

const USAGE = `usage: node constraint-check.mjs --pr <n> [--repo <owner/name>]
       node constraint-check.mjs --base <ref> [--head <ref>]
       node constraint-check.mjs --diff <file>
  Prints JSON: {ok, findings: [{rule, file, line, problem, fix}]}. Every finding is blocking.
exit codes: 0 clean, 1 findings, 2 bad usage, 4 GitHub unreachable`;

/** @param {string[]} argv */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        pr: { type: 'string' },
        repo: { type: 'string' },
        base: { type: 'string' },
        head: { type: 'string', default: 'HEAD' },
        diff: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  const sources = [values.pr, values.base, values.diff].filter((v) => v !== undefined);
  if (
    values.help ||
    sources.length !== 1 ||
    (values.pr !== undefined && !/^\d+$/.test(values.pr))
  ) {
    process.stderr.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }

  let diff;
  try {
    if (values.pr) {
      diff = ghRun(['pr', 'diff', values.pr, ...(values.repo ? ['--repo', values.repo] : [])]);
    } else if (values.base) {
      diff = execFileSync('git', ['diff', '--no-color', `${values.base}...${values.head}`], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
    } else {
      diff = readFileSync(/** @type {string} */ (values.diff), 'utf8');
    }
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ ok: false, error: /** @type {Error} */ (err).message })}\n`,
    );
    return err instanceof GitHubUnavailableError ? 4 : 2;
  }
  const findings = checkDiff(diff);
  process.stdout.write(`${JSON.stringify({ ok: findings.length === 0, findings }, null, 2)}\n`);
  return findings.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

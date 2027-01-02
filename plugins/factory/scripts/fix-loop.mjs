#!/usr/bin/env node
// @ts-check
// Verify's fix loop (SPEC-verify, Phase B). Reads the verify workflow's result, decides what
// comes next (release, another fix loop, or blocked), and files each blocking finding Build can
// fix as a factory:ready, factory:found-in-verify issue. Safe to run twice: an open issue with the
// same key is reused.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GitHubUnavailableError, ghJson, ghRun } from './lib/gh.mjs';
import { decide, findingIssue, isStuckOnControl, MAX_LOOPS } from './lib/fix-loop.mjs';
import { recordIssue } from './lib/ledger-cli.mjs';
import { taskKey } from './lib/task-issue.mjs';

const USAGE = `usage: node fix-loop.mjs --result <verify-result.json> [--repo <owner/name>] [--dry-run]
  Prints JSON: {next: release|fix|blocked, loop, reason, issues: [{number, url, title, created}], warnings}.
  The loop count comes from the result (verify-plan.mjs read it from GitHub); at most ${MAX_LOOPS}.
exit codes: 0 decided, 1 unreadable result, 2 bad usage, 4 GitHub unreachable`;

/** @param {string[]} argv */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        result: { type: 'string' },
        repo: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  if (values.help || !values.result) {
    process.stderr.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  let result;
  try {
    result = JSON.parse(readFileSync(values.result, 'utf8'));
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ ok: false, error: `can't read the result: ${/** @type {Error} */ (err).message}` })}\n`,
    );
    return 1;
  }
  const loop = Number.isInteger(result?.loop) ? result.loop : 0;
  const repo = values.repo ? ['--repo', values.repo] : [];
  let releasePr = null;
  if (isStuckOnControl(result, loop)) {
    try {
      [releasePr = null] = ghJson([
        'pr',
        'list',
        ...repo,
        '--base',
        'main',
        '--head',
        'develop',
        '--label',
        'factory:release',
        '--state',
        'open',
        '--json',
        'number,url',
      ]);
    } catch (err) {
      const error = /** @type {Error} */ (err).message;
      process.stdout.write(`${JSON.stringify({ ok: false, error })}\n`);
      return err instanceof GitHubUnavailableError ? 4 : 1;
    }
  }
  const decision = decide(result, loop, MAX_LOOPS, releasePr);
  /** @type {{ number: number, url: string, title: string, created: boolean }[]} */
  const issues = [];
  /** @type {string[]} */
  const warnings = [];

  if (decision.file.length && !values['dry-run']) {
    try {
      const open = ghJson([
        'issue',
        'list',
        ...repo,
        '--label',
        'factory:found-in-verify',
        '--state',
        'open',
        '--limit',
        '200',
        '--json',
        'number,url,body',
      ]);
      decision.file.forEach((finding, index) => {
        const issue = findingIssue(finding, decision.loop, index, result?.platform);
        const existing = open.find(
          (/** @type {{ body: string }} */ o) => taskKey(o.body) === issue.key,
        );
        if (existing) {
          issues.push({
            number: existing.number,
            url: existing.url,
            title: issue.title,
            created: false,
          });
          return;
        }
        const url = ghRun(
          [
            'issue',
            'create',
            ...repo,
            '--title',
            issue.title,
            '--body-file',
            '-',
            ...issue.labels.flatMap((l) => ['--label', l]),
          ],
          { input: issue.body },
        ).trim();
        const number = Number(/\/issues\/(\d+)/.exec(url)?.[1]);
        issues.push({ number, url, title: issue.title, created: true });
        const warning = recordIssue(number, 'ready');
        if (warning) warnings.push(warning);
      });
    } catch (err) {
      const error = /** @type {Error} */ (err).message;
      process.stdout.write(
        `${JSON.stringify({ ok: false, ...decision, file: undefined, issues, error })}\n`,
      );
      return err instanceof GitHubUnavailableError ? 4 : 1;
    }
  }
  const { file, ...rest } = decision;
  const out = { ok: true, ...rest, toFile: file.length, issues, warnings: [...new Set(warnings)] };
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

#!/usr/bin/env node
// @ts-check
// Build's failure policy for one issue (SPEC-build, "Failure handling"): label it
// factory:blocked, say why and what unblocks it, turn its PR into a draft, and record it in the
// ledger. The build workflow runs it when an issue runs out of attempts; /factory:build runs it
// again for any block the workflow couldn't record. Safe to run twice.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GitHubUnavailableError, ghJson, ghRun } from './lib/gh.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';

const USAGE = `usage: node block-issue.mjs <issue> --phase <implement|review|ci> --reason "<why>" --action "<what unblocks it>" [--pr <n>] [--repo <owner/name>]
  Prints JSON: {ok, issue, pr, done: [...], warnings}.
exit codes: 0 recorded, 2 bad usage, 4 GitHub unreachable`;

export const MARKER = '<!-- factory:blocked -->';
const PHASES = ['implement', 'review', 'ci'];
const UNREADY = ['factory:ready', 'factory:in-progress'];

/**
 * @param {{ phase: string, reason: string, action: string }} block
 * @returns {string}
 */
export function issueComment({ phase, reason, action }) {
  return [
    MARKER,
    `**Build stopped on this issue** (${phase === 'ci' ? 'CI' : phase}): ${reason}`,
    '',
    `**To unblock:** ${action}`,
    '',
    'The next `/factory:build` takes only `factory:ready` issues, so remove `factory:blocked` when you add it back.',
  ].join('\n');
}

/**
 * @param {number} issue
 * @param {string} reason
 */
export function prComment(issue, reason) {
  return `${MARKER}\nBuild stopped here and left this PR as a draft for you: ${reason}\n\nSee #${issue} for what unblocks it.`;
}

/** @param {string[]} argv */
function main(argv) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        phase: { type: 'string' },
        reason: { type: 'string' },
        action: { type: 'string' },
        pr: { type: 'string' },
        repo: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  const [issueText, ...extra] = positionals;
  const bad =
    !issueText ||
    extra.length > 0 ||
    !/^\d+$/.test(issueText) ||
    !PHASES.includes(values.phase ?? '') ||
    !values.reason?.trim() ||
    !values.action?.trim() ||
    (values.pr !== undefined && !/^\d+$/.test(values.pr));
  if (values.help || bad) {
    process.stderr.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  const issue = Number(issueText);
  const pr = values.pr ? Number(values.pr) : 0;
  const repo = values.repo ? ['--repo', values.repo] : [];
  const block = {
    phase: /** @type {string} */ (values.phase),
    reason: /** @type {string} */ (values.reason).trim(),
    action: /** @type {string} */ (values.action).trim(),
  };
  /** @type {string[]} */
  const done = [];
  /** @type {string[]} */
  const warnings = [];

  try {
    const view = ghJson(['issue', 'view', String(issue), ...repo, '--json', 'labels,comments']);
    const labels = new Set(view.labels.map((/** @type {{ name: string }} */ l) => l.name));
    const remove = UNREADY.filter((label) => labels.has(label)).flatMap((l) => [
      '--remove-label',
      l,
    ]);
    if (!labels.has('factory:blocked') || remove.length) {
      ghRun(['issue', 'edit', String(issue), ...repo, '--add-label', 'factory:blocked', ...remove]);
    }
    done.push('labelled factory:blocked');
    const comment = issueComment(block);
    const already = view.comments.some((/** @type {{ body: string }} */ c) => c.body === comment);
    if (!already)
      ghRun(['issue', 'comment', String(issue), ...repo, '--body-file', '-'], { input: comment });
    done.push('commented on the issue');

    if (pr) {
      const prView = ghJson(['pr', 'view', String(pr), ...repo, '--json', 'state,isDraft']);
      if (prView.state === 'OPEN' && !prView.isDraft) {
        ghRun(['pr', 'ready', String(pr), ...repo, '--undo']);
        ghRun(['pr', 'comment', String(pr), ...repo, '--body-file', '-'], {
          input: prComment(issue, block.reason),
        });
        done.push(`made PR #${pr} a draft`);
      } else if (prView.state !== 'OPEN') {
        warnings.push(`PR #${pr} is ${prView.state.toLowerCase()}, so it was left as it is`);
      }
    }
  } catch (err) {
    const error = /** @type {Error} */ (err).message;
    process.stdout.write(`${JSON.stringify({ ok: false, issue, pr, done, error })}\n`);
    return err instanceof GitHubUnavailableError ? 4 : 1;
  }

  const ledgerWarning = recordInLedger(issue, pr);
  if (ledgerWarning) warnings.push(ledgerWarning);
  else done.push('recorded in the ledger');
  process.stdout.write(`${JSON.stringify({ ok: true, issue, pr, done, warnings }, null, 2)}\n`);
  return 0;
}

/**
 * `ledger issue <n> blocked`, when this repo has a ledger. A failure is a warning: GitHub is the
 * source of truth and `ledger rebuild` reads the label back.
 * @param {number} issue
 * @param {number} pr
 * @returns {string | null}
 */
function recordInLedger(issue, pr) {
  if (!existsSync(join(resolveFactoryDir(), 'ledger.json')))
    return 'no ledger here, so only GitHub was updated';
  const ledger = join(dirname(fileURLToPath(import.meta.url)), 'ledger.mjs');
  const args = [ledger, 'issue', String(issue), 'blocked', ...(pr ? ['--pr', String(pr)] : [])];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (result.status === 0) return null;
  return `the ledger wasn't updated (${(result.stderr || '').trim().split('\n')[0]}); run \`ledger rebuild\` later`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

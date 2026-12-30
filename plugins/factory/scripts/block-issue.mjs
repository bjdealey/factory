#!/usr/bin/env node
// @ts-check
// Build's failure policy for one issue (SPEC-build, "Failure handling"): label it
// factory:blocked, say why and what unblocks it, turn its PR into a draft, and record it in the
// ledger. The build workflow runs it when an issue runs out of attempts; /factory:build runs it
// again for any block the workflow couldn't record. Safe to run twice.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GitHubUnavailableError, ghJson, ghRun } from './lib/gh.mjs';
import { redactRailwayUrls } from './lib/public-text.mjs';
import { recordIssue } from './lib/ledger-cli.mjs';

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

/**
 * Makes the PR a draft. Returns why it couldn't, which mustn't stop the block being recorded: a
 * cloud session has only an unofficial way to do it.
 * @param {number} pr @param {string[]} repo
 */
function makeDraft(pr, repo) {
  try {
    ghRun(['pr', 'ready', String(pr), ...repo, '--undo']);
    return '';
  } catch (err) {
    if (err instanceof GitHubUnavailableError) return err.message;
    throw err;
  }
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
    const comment = redactRailwayUrls(issueComment(block)); // as ghRun posts it
    const already = view.comments.some((/** @type {{ body: string }} */ c) => c.body === comment);
    if (!already)
      ghRun(['issue', 'comment', String(issue), ...repo, '--body-file', '-'], { input: comment });
    done.push('commented on the issue');

    if (pr) {
      const prView = ghJson(['pr', 'view', String(pr), ...repo, '--json', 'state,isDraft']);
      if (prView.state === 'OPEN' && !prView.isDraft) {
        const failed = makeDraft(pr, repo);
        if (failed) {
          warnings.push(`PR #${pr} isn't a draft, so convert it on GitHub: ${failed}`);
        } else {
          ghRun(['pr', 'comment', String(pr), ...repo, '--body-file', '-'], {
            input: prComment(issue, block.reason),
          });
          done.push(`made PR #${pr} a draft`);
        }
      } else if (prView.state !== 'OPEN') {
        warnings.push(`PR #${pr} is ${prView.state.toLowerCase()}, so it was left as it is`);
      }
    }
  } catch (err) {
    const error = /** @type {Error} */ (err).message;
    process.stdout.write(`${JSON.stringify({ ok: false, issue, pr, done, error })}\n`);
    return err instanceof GitHubUnavailableError ? 4 : 1;
  }

  const ledgerWarning = recordIssue(issue, 'blocked', pr);
  if (ledgerWarning) warnings.push(ledgerWarning);
  else done.push('recorded in the ledger');
  process.stdout.write(`${JSON.stringify({ ok: true, issue, pr, done, warnings }, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

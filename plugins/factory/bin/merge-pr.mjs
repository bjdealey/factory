#!/usr/bin/env node
// @ts-check
// Merges one checked pull request into develop. Build's fixer uses it on every machine, in place
// of `gh pr merge`, which a cloud session refuses. It can't merge into main: that's the owner's.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkDiff } from './lib/constraint-check.mjs';
import { GitHubUnavailableError, ghRun } from './lib/gh.mjs';
import { MergeUnknownError, mergeIntoDevelop } from './lib/merge.mjs';

const USAGE = `usage: node merge-pr.mjs <pr> --repo <owner/name> --subject "<squash commit subject>"
  Squash-merges an open PR into develop: never into another branch, from a fork, as a draft, with
  conflicts, with a constraint-check finding, or without a passed \`ci\` and every check finished.
Prints JSON: {ok: true, pr, sha, branchDeleted}, {ok: false, pr, reason} or {ok: false, pr, error}.
exit codes: 0 merged, now or before, 1 refused (reason), 2 bad usage, 4 GitHub can't be read or
            refused the merge (error)`;

/**
 * What the constraint check says against the PR, or ''.
 * @param {string} repo @param {number} pr
 */
function constraints(repo, pr) {
  const findings = checkDiff(ghRun(['pr', 'diff', String(pr), '--repo', repo]));
  if (findings.length === 0) return '';
  const list = findings.map((f) => `${f.rule} in ${f.file}${f.line ? `:${f.line}` : ''}`);
  return `the constraint check found ${[...new Set(list)].join(', ')}`;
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
        repo: { type: 'string' },
        subject: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  const { repo = '', subject = '' } = values;
  if (
    values.help ||
    positionals.length !== 1 ||
    !/^[1-9]\d*$/.test(positionals[0]) ||
    !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    !subject.trim() ||
    /[\r\n]/.test(subject)
  ) {
    process.stderr.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  const pr = Number(positionals[0]);
  /** @param {object} result @param {number} code */
  const done = (result, code) => {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return code;
  };
  try {
    const result = mergeIntoDevelop({ repo, pr, subject, inspect: () => constraints(repo, pr) });
    if (!result.merged) return done({ ok: false, pr, reason: result.reason }, 1);
    return done({ ok: true, pr, sha: result.sha, branchDeleted: result.branchDeleted }, 0);
  } catch (err) {
    // Only a read that failed, or a plain no from GitHub, proves that nothing merged.
    const known = err instanceof GitHubUnavailableError && !(err instanceof MergeUnknownError);
    const message = err instanceof Error ? err.message : String(err);
    return done({ ok: false, pr, error: `${known ? 'nothing was merged: ' : ''}${message}` }, 4);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

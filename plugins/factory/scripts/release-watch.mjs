#!/usr/bin/env node
// @ts-check
// After Gate 2 (SPEC-verify): records the merge, waits for release.yml's run on the merge
// commit to finish (read-only: it never starts, re-runs or cancels a run), and records the
// outcome. Success: `ledger release <tag>`, so the stage moves to operate. A failed or rolled-back
// release: `ledger block` with the issue release.yml opened, which Operate triages. Run it as a
// background shell command; it spends no model tokens while it waits.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GitHubUnavailableError, ghJson } from './lib/gh.mjs';
import { ledger } from './lib/ledger-cli.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';
import { sleepSync } from './lib/sleep.mjs';

const USAGE = `usage: node release-watch.mjs <release pr> [--repo <owner/name>] [--timeout <minutes>]
                             [--interval <seconds>]
  --timeout   how long to wait for release.yml to finish (default 45, for an app 110:
              its release waits for Expo's builds, which can take hours)
  --interval  seconds between reads (default 30)
Prints JSON: {outcome: released|rolled-back|failed|timeout, pr, run, tag, issue, detail, warnings}.
exit codes: 0 released, 1 the release failed or rolled back, 2 bad usage (or the PR isn't merged),
            4 GitHub unreachable, 8 timed out`;

const ROLLBACK = /<!--\s*factory:release-rollback\s+(\S+)\s*-->/;

/**
 * @typedef {{ databaseId: number, headSha: string, status: string, conclusion: string, url: string, event?: string }} GhRun
 * @typedef {{ number: number, title: string, body: string, createdAt: string }} GhIssue
 */

/**
 * What a finished release run means. Pure.
 * @param {GhRun} run
 * @param {{ tagName: string, isDraft: boolean, publishedAt: string }[]} releases
 * @param {GhIssue[]} issues open issues labelled bug
 * @param {string} mergedAt
 * @param {'web' | 'mobile' | 'extension'} [platform]  an app's release goes to testers, and an extension's is a zip
 */
export function outcomeOf(run, releases, issues, mergedAt, platform = 'web') {
  if (run.conclusion === 'success') {
    const release = releases
      .filter((r) => !r.isDraft && /^v\d+\.\d+\.\d+/.test(r.tagName) && r.publishedAt >= mergedAt)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
    if (release) {
      return {
        outcome: 'released',
        tag: release.tagName,
        issue: null,
        detail: {
          web: `${release.tagName} is live (${run.url})`,
          mobile: `${release.tagName} is with the stores for your testers, not public (${run.url})`,
          extension: `${release.tagName} is published on GitHub, to install or update by hand (${run.url})`,
        }[platform],
      };
    }
    return {
      outcome: 'failed',
      tag: null,
      issue: null,
      detail: `release.yml succeeded but published no release (${run.url}): check the run`,
    };
  }
  const issue = issues
    .filter((i) => ROLLBACK.test(i.body) && i.createdAt >= mergedAt)
    .sort((a, b) => b.number - a.number)[0];
  if (issue) {
    return {
      outcome: /^Rolled back /.test(issue.title) ? 'rolled-back' : 'failed',
      tag: ROLLBACK.exec(issue.body)?.[1] ?? null,
      issue: issue.number,
      detail: `${issue.title} (#${issue.number}, ${run.url})`,
    };
  }
  return {
    outcome: 'failed',
    tag: null,
    issue: null,
    detail: `release.yml ${run.conclusion} without opening an issue: ${run.url}`,
  };
}

/** What the ledger's product is. Without a ledger that can be read, it's taken for a site. */
function readPlatform() {
  try {
    const ledgerFile = join(resolveFactoryDir(), 'ledger.json');
    const { platforms } = JSON.parse(readFileSync(ledgerFile, 'utf8'));
    if (platforms?.includes('extension')) return 'extension';
    return platforms?.includes('mobile') ? 'mobile' : 'web';
  } catch {
    return 'web';
  }
}

/** @param {string[]} argv */
function main(argv) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: {
        repo: { type: 'string' },
        timeout: { type: 'string' },
        interval: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      allowPositionals: true,
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  const number = (/** @type {string | undefined} */ text, /** @type {number} */ fallback) =>
    text === undefined ? fallback : /^\d+$/.test(text) ? Number(text) : NaN;
  const pr = number(positionals[0], NaN);
  const platform = readPlatform();
  const timeout = number(values.timeout, platform === 'mobile' ? 110 : 45);
  const interval = number(values.interval, 30);
  if (values.help || positionals.length !== 1 || [pr, timeout, interval].some(Number.isNaN)) {
    process.stderr.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  const r = values.repo ? ['--repo', values.repo] : [];
  /** @param {Record<string, unknown>} out @param {number} code */
  const done = (out, code) => {
    process.stdout.write(`${JSON.stringify({ pr, ...out }, null, 2)}\n`);
    return code;
  };
  try {
    const view = ghJson(['pr', 'view', String(pr), ...r, '--json', 'state,mergeCommit,mergedAt']);
    if (view.state !== 'MERGED' || !view.mergeCommit?.oid) {
      process.stderr.write(`release-watch: PR #${pr} isn't merged (${view.state})\n`);
      return 2;
    }
    /** @type {string[]} */
    const warnings = [];
    const note = (/** @type {string | null} */ w) => void (w && warnings.push(w));
    note(ledger(['gate', 'gate2', 'passed', '--pr', String(pr)]));

    const until = Date.now() + timeout * 60_000;
    /** @type {GhRun | null} */
    let run = null;
    for (;;) {
      /** @type {GhRun[]} */
      const runs = ghJson([
        'run',
        'list',
        ...r,
        '--workflow',
        'release.yml',
        '--limit',
        '10',
        '--json',
        'databaseId,headSha,status,conclusion,url,event',
      ]);
      // A rollback is started by hand, on the same commit.
      const release = (/** @type {GhRun} */ candidate) =>
        candidate.headSha === view.mergeCommit.oid && candidate.event !== 'workflow_dispatch';
      run = runs.find(release) ?? null;
      if ((run && run.status === 'completed') || Date.now() >= until) break;
      sleepSync(interval * 1000);
    }
    if (!run || run.status !== 'completed') {
      const detail = run
        ? `release.yml is still ${run.status} after ${timeout} minutes: ${run.url}`
        : `release.yml hasn't started for ${view.mergeCommit.oid.slice(0, 7)} after ${timeout} minutes`;
      return done(
        { outcome: 'timeout', run: run?.url ?? null, tag: null, issue: null, detail, warnings },
        8,
      );
    }
    const releases = ghJson([
      'release',
      'list',
      ...r,
      '--limit',
      '10',
      '--json',
      'tagName,isDraft,publishedAt',
    ]);
    const issues = ghJson([
      'issue',
      'list',
      ...r,
      '--label',
      'bug',
      '--state',
      'open',
      '--limit',
      '30',
      '--json',
      'number,title,body,createdAt',
    ]);
    const result = outcomeOf(run, releases, issues, view.mergedAt, platform);
    if (result.outcome === 'released' && result.tag) {
      note(ledger(['release', result.tag]));
    } else {
      note(
        ledger([
          'block',
          result.detail.slice(0, 480),
          ...(result.issue ? ['--issue', String(result.issue)] : []),
        ]),
      );
    }
    return done({ ...result, run: run.url, warnings }, result.outcome === 'released' ? 0 : 1);
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ pr, outcome: 'error', detail: /** @type {Error} */ (err).message })}\n`,
    );
    return err instanceof GitHubUnavailableError ? 4 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

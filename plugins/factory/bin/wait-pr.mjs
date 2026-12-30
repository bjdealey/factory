#!/usr/bin/env node
// @ts-check
// The gate wait (SPEC-define "Gate 1 wait", R4-6). Run it as a background shell command: it
// spends no model tokens while it waits, and exits on the first thing Claude must act on:
//   merged   the PR was merged
//   closed   the PR was closed without merging
//   comment  a new comment or review from someone with write access to the repo
// It blocks on `gh event listen` (gh ≥ 2.106), which wakes on merges, closes and reviews, and
// re-reads the PR at least every 30 minutes for plain comments, which send no event. With an
// older gh it polls every --interval seconds instead.
//
// Comments from people without write access are counted but never reported: on a public repo
// anyone can comment. Comments containing <!-- factory:reply --> are Claude's own replies (it
// posts as the owner's account), so they're skipped too.
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { GitHubUnavailableError, ghJson, ghStatus } from './lib/gh.mjs';
import { sleepSync } from './lib/sleep.mjs';

const USAGE = `usage: node wait-pr.mjs <pr number> [--repo <owner/name>] [--since <ISO time> | --unanswered]
                       [--interval <seconds>] [--timeout <minutes>] [--poll]
  --since     report only comments newer than this; pass the previous result's "since"
              (default: anything already on the PR when it starts is old)
  --unanswered  when there's no previous result: report comments newer than Claude's last
              reply on the PR, or all of them if it never replied
  --interval  seconds between reads when polling, or after a failed read (default 120)
  --timeout   give up after this many minutes (default: wait until something happens)
  --poll      don't use gh event listen
Prints one JSON object: {event, pr, url, state, comments, ignored, since}.
exit codes: 0 something happened, 2 bad usage, 4 GitHub unreachable, 8 --timeout passed`;

/** Who counts as a reviewer: GitHub's author associations for people with write access. */
const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
export const REPLY_MARKER = '<!-- factory:reply -->';
const LISTEN_EVENTS = [
  'com.github.pull_request.state.changed.v1',
  'com.github.pull_request.review.submitted.v1',
].join(',');
/** The longest single `gh event listen`, so plain comments are seen within this many minutes. */
const LISTEN_MINUTES = 30;
/** Consecutive failed reads before giving up (about an hour at the default interval). */
const MAX_FAILURES = 30;
const MAX_BODY = 20_000;

/**
 * @typedef {object} Feedback
 * @property {'comment' | 'review'} kind
 * @property {string} id
 * @property {string} author
 * @property {string} body
 * @property {string} at
 * @property {string} [url]
 * @property {string} [state]  a review's state, e.g. COMMENTED
 */

/**
 * @typedef {object} PrView
 * @property {number} number
 * @property {string} url
 * @property {string} state  OPEN, MERGED or CLOSED
 * @property {string} updatedAt
 * @property {string} [createdAt]
 * @property {{ id: string, author?: { login: string }, authorAssociation: string, body: string, createdAt: string, url?: string, isMinimized?: boolean }[]} comments
 * @property {{ id: string, author?: { login: string }, authorAssociation: string, body: string, submittedAt: string, state: string }[]} reviews
 */

/**
 * @param {number} pr
 * @param {string | undefined} repo
 * @returns {PrView}
 */
function readPr(pr, repo) {
  return ghJson([
    'pr',
    'view',
    String(pr),
    ...(repo ? ['--repo', repo] : []),
    '--json',
    'number,url,state,createdAt,updatedAt,comments,reviews',
  ]);
}

/**
 * Splits a PR's comments and reviews into what's new and from a reviewer, and how many others
 * were skipped because the author has no write access.
 * @param {PrView} view
 * @param {{ since: string | null, baseline: Set<string> | null }} seen
 * @returns {{ fresh: Feedback[], ignored: number, latest: string }}
 */
export function newFeedback(view, { since, baseline }) {
  /** @type {(Feedback & { association: string, skip: boolean })[]} */
  const all = [
    ...view.comments.map((c) => ({
      kind: /** @type {const} */ ('comment'),
      id: c.id,
      author: c.author?.login ?? 'ghost',
      association: c.authorAssociation,
      body: c.body ?? '',
      at: c.createdAt,
      url: c.url,
      skip: Boolean(c.isMinimized),
    })),
    ...view.reviews
      .filter((r) => r.state !== 'PENDING')
      .map((r) => ({
        kind: /** @type {const} */ ('review'),
        id: r.id,
        author: r.author?.login ?? 'ghost',
        association: r.authorAssociation,
        body: r.body ?? '',
        at: r.submittedAt,
        state: r.state,
        // An approval with no text asks for nothing; merging is the decision.
        skip: r.state === 'APPROVED' && !(r.body ?? '').trim(),
      })),
  ];
  const isNew = (/** @type {{ id: string, at: string }} */ item) =>
    since ? item.at > since : !baseline?.has(item.id);
  let latest = since && since > view.updatedAt ? since : view.updatedAt;
  for (const item of all) if (item.at > latest) latest = item.at;

  const candidates = all.filter(
    (item) => isNew(item) && !item.skip && !item.body.includes(REPLY_MARKER),
  );
  return {
    fresh: candidates
      .filter((item) => TRUSTED.has(item.association))
      .sort((a, b) => a.at.localeCompare(b.at))
      .map(({ association: _a, skip: _s, ...item }) => ({
        ...item,
        body:
          item.body.length > MAX_BODY
            ? `${item.body.slice(0, MAX_BODY)}\n[cut at ${MAX_BODY} characters]`
            : item.body,
      })),
    ignored: candidates.filter((item) => !TRUSTED.has(item.association)).length,
    latest,
  };
}

/**
 * The time of Claude's last reply on the PR, or of the PR itself. Only someone with write access
 * can have posted a reply: anyone else could hide a comment by posting the marker.
 * @param {PrView} view
 */
export function lastReply(view) {
  const replies = view.comments
    .filter((c) => TRUSTED.has(c.authorAssociation) && (c.body ?? '').includes(REPLY_MARKER))
    .map((c) => c.createdAt);
  return replies.sort().at(-1) ?? view.createdAt ?? '1970-01-01T00:00:00Z';
}

/**
 * What Claude must act on, if anything.
 * @param {PrView} view
 * @param {{ fresh: Feedback[] }} feedback
 * @returns {'merged' | 'closed' | 'comment' | null}
 */
export function wakeReason(view, feedback) {
  if (view.state === 'MERGED') return 'merged';
  if (view.state === 'CLOSED') return 'closed';
  return feedback.fresh.length ? 'comment' : null;
}

/** @param {unknown} value */
const printJson = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
/** @param {string} text */
const tell = (text) => process.stderr.write(`${text}\n`);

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
        since: { type: 'string' },
        unanswered: { type: 'boolean', default: false },
        interval: { type: 'string', default: '120' },
        timeout: { type: 'string' },
        poll: { type: 'boolean', default: false },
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
  const pr = Number(positionals[0]);
  const interval = Number(values.interval);
  const timeout = values.timeout === undefined ? Infinity : Number(values.timeout);
  const problems = [
    positionals.length !== 1 || !Number.isInteger(pr) || pr < 1 ? 'give one PR number' : '',
    values.repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(values.repo)
      ? '--repo must look like owner/name'
      : '',
    values.since !== undefined && Number.isNaN(Date.parse(values.since))
      ? '--since must be an ISO time'
      : '',
    values.since !== undefined && values.unanswered ? 'give --since or --unanswered, not both' : '',
    !(interval >= 0) ? '--interval must be a number of seconds' : '',
    !(timeout >= 0) ? '--timeout must be a number of minutes' : '',
  ].filter(Boolean);
  if (problems.length) {
    tell(`${problems.join('; ')}\n${USAGE}`);
    return 2;
  }

  const repo = values.repo;
  const deadline = Date.now() + timeout * 60_000;
  /** @type {PrView} */
  let view;
  try {
    view = readPr(pr, repo);
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    printJson({ event: 'error', pr, error: err.message });
    return 4;
  }
  const since = values.unanswered ? lastReply(view) : values.since;
  const seen = {
    since: since ? new Date(since).toISOString().replace('.000Z', 'Z') : null,
    baseline: since ? null : new Set([...view.comments, ...view.reviews].map((i) => i.id)),
  };
  let listen = !values.poll;
  let failures = 0;

  for (;;) {
    const feedback = newFeedback(view, seen);
    const event = wakeReason(view, feedback);
    if (event) {
      printJson({
        event,
        pr: view.number,
        url: view.url,
        state: view.state,
        comments: feedback.fresh,
        ignored: feedback.ignored,
        since: feedback.latest,
      });
      return 0;
    }

    const left = deadline - Date.now();
    if (left <= 0) {
      printJson({
        event: 'timeout',
        pr: view.number,
        url: view.url,
        state: view.state,
        comments: [],
        ignored: feedback.ignored,
        since: feedback.latest,
      });
      return 8;
    }

    let waited = false;
    if (listen && failures === 0) {
      const minutes = Math.max(1, Math.min(LISTEN_MINUTES, Math.ceil(left / 60_000)));
      const result = ghStatus([
        'event',
        'listen',
        '--resource',
        view.url,
        '--event',
        LISTEN_EVENTS,
        '--timeout',
        `${minutes}m`,
      ]);
      if (result.status === 0 || result.status === 8) {
        waited = true;
      } else if (/unknown (command|flag)|not a gh command/i.test(result.stderr)) {
        listen = false;
        tell('This gh has no `gh event listen` (gh 2.106 or later); polling instead.');
      } else {
        tell(`gh event listen failed: ${result.stderr.trim().split('\n')[0]}`);
      }
    }
    if (!waited) sleepSync(Math.min(interval * 1000, Math.max(0, deadline - Date.now())));

    try {
      view = readPr(pr, repo);
      failures = 0;
    } catch (err) {
      if (!(err instanceof GitHubUnavailableError)) throw err;
      failures += 1;
      tell(`Couldn't read PR #${pr} (${failures} in a row): ${err.message}`);
      if (failures >= MAX_FAILURES) {
        printJson({
          event: 'error',
          pr,
          error: err.message,
          since: newFeedback(view, seen).latest,
        });
        return 4;
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

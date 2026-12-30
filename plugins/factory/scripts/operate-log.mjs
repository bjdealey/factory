#!/usr/bin/env node
// @ts-check
// Operate's memory between runs (SPEC-operate). Cloud runs start fresh, so each run reads the
// entries on the product's operate-log issue, learns its cursor and whether this week's budget
// still allows fixes, and ends by posting a new entry. This script only turns text into text:
// the run fetches the comments and posts the entry with whatever GitHub access it has.
//
// It runs in two places: from the plugin (/factory:triage), and in product repos, which carry a
// copy at .factory/operate/operate-log.mjs because cloud runs don't load plugins (`npm run
// workflows` keeps the copy in step). So it imports nothing but Node.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

/** A week's allowance in agent calls. Keep in step with ESTIMATES in bin/budget.mjs. */
export const WEEKLY_AGENT_CALLS = 630;
/** Operate's share of a week, for each live product. */
export const OPERATE_SHARE = 0.05;
/** What a run that fixes two issues can cost: triage, then two hotfixes. */
export const FIX_RUN_CALLS = 8;
/** Weeks start on Monday, here. */
export const TIME_ZONE = 'Europe/London';
export const KINDS = ['daily', 'issue', 'manual'];
export const CLASSES = ['code-bug', 'config-or-env', 'external', 'noise', 'needs-triage'];
export const MODES = ['full', 'triage-only'];

const ENTRY = /<!--\s*factory:operate-log\s+(\{.*?\})\s*-->/s;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * @typedef {object} Triaged
 * @property {number} issue
 * @property {string} class
 */
/**
 * What one run did, as the run reports it.
 * @typedef {object} Run
 * @property {string} kind      daily | issue | manual
 * @property {number} calls     agent calls this run used
 * @property {string} [mode]    the mode it ran in (default: what `state` said)
 * @property {string} [cursor]  ISO time the next run reads from (default: now)
 * @property {Triaged[]} [triaged]
 * @property {number[]} [prs]          draft hotfix PRs opened
 * @property {number[]} [needsHuman]   issues labelled factory:needs-human
 * @property {string[]} [notes]        short lines, e.g. the poller health check
 */
/**
 * What an entry's hidden marker records.
 * @typedef {object} Entry
 * @property {number} v
 * @property {string} kind
 * @property {string} at
 * @property {string} cursor
 * @property {string} week       the Monday the week starts, YYYY-MM-DD
 * @property {number} calls
 * @property {number} weekCalls  this week's running total, this run included
 * @property {string} mode
 * @property {Triaged[]} triaged
 * @property {number[]} prs
 * @property {number[]} needsHuman
 */
/**
 * @typedef {object} Comment
 * @property {string} body
 * @property {string} [author]  login
 */
/**
 * @typedef {object} Options
 * @property {Date} now
 * @property {string[]} [trust]  only entries by these logins count (all, when empty)
 * @property {number} [weekly]   a week's allowance in agent calls
 */
/**
 * @typedef {object} State
 * @property {string} week
 * @property {number} weekCalls
 * @property {number} limit      Operate's share of the week, in agent calls
 * @property {number} threshold  above this many calls, runs only triage
 * @property {string} mode       full | triage-only
 * @property {string | null} cursor
 * @property {Entry | null} last
 * @property {number} entries    entries read
 * @property {number} ignored    entries skipped: by someone not trusted, or malformed
 */

/**
 * @typedef {object} Posted
 * @property {Entry} entry       what the marker records
 * @property {string} markdown   the comment to post
 * @property {State} next        where the next run will stand
 */

export class UsageError extends Error {}

/**
 * The Monday (in London) that starts the week `at` falls in.
 * @param {Date} at
 */
export function weekOf(at) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const back = WEEKDAYS.indexOf(parts.weekday);
  if (back < 0) throw new Error(`unexpected weekday ${parts.weekday}`);
  const monday = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - back);
  return new Date(monday).toISOString().slice(0, 10);
}

/** @param {Date} at */
function londonTime(at) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TIME_ZONE,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}`;
}

/** @param {unknown} n */
const count = (n) => Number.isInteger(n) && /** @type {number} */ (n) >= 0;
/** @param {unknown} n */
const issueNumber = (n) => Number.isInteger(n) && /** @type {number} */ (n) > 0;

/**
 * Problems with what a run reports; empty when it's fine.
 * @param {any} run
 */
export function checkRun(run) {
  if (!run || typeof run !== 'object' || Array.isArray(run)) return ['the run must be an object'];
  const errors = [];
  if (!KINDS.includes(run.kind)) errors.push(`kind must be one of ${KINDS.join(', ')}`);
  if (!count(run.calls)) errors.push('calls must be a whole number, 0 or more');
  if (run.mode !== undefined && !MODES.includes(run.mode)) {
    errors.push(`mode must be one of ${MODES.join(', ')}`);
  }
  if (run.cursor !== undefined && !ISO.test(run.cursor)) {
    errors.push('cursor must be an ISO time in UTC, like 2026-12-16T07:00:00Z');
  }
  const triaged = run.triaged ?? [];
  if (
    !Array.isArray(triaged) ||
    !triaged.every((t) => t && issueNumber(t.issue) && CLASSES.includes(t.class))
  ) {
    errors.push(`triaged must be a list of {issue, class}, class one of ${CLASSES.join(', ')}`);
  }
  for (const key of ['prs', 'needsHuman']) {
    const list = run[key] ?? [];
    if (!Array.isArray(list) || !list.every(issueNumber)) {
      errors.push(`${key} must be a list of issue or PR numbers`);
    }
  }
  const notes = run.notes ?? [];
  if (
    !Array.isArray(notes) ||
    notes.length > 5 ||
    !notes.every((n) => typeof n === 'string' && n.trim() && n.length <= 200 && !/[\r\n]/.test(n))
  ) {
    errors.push('notes must be at most 5 single lines of up to 200 characters');
  }
  return errors;
}

/**
 * The entry a comment records, or null when it isn't one or doesn't hold together.
 * @param {string} body
 * @returns {Entry | null}
 */
export function parseEntry(body) {
  const match = ENTRY.exec(String(body));
  if (!match) return null;
  /** @type {any} */
  let e;
  try {
    e = JSON.parse(match[1]);
  } catch {
    return null;
  }
  const ok =
    e &&
    e.v === 1 &&
    KINDS.includes(e.kind) &&
    ISO.test(e.at) &&
    ISO.test(e.cursor) &&
    DAY.test(e.week) &&
    count(e.calls) &&
    count(e.weekCalls) &&
    e.weekCalls >= e.calls &&
    MODES.includes(e.mode) &&
    checkRun({
      kind: e.kind,
      calls: e.calls,
      triaged: e.triaged,
      prs: e.prs,
      needsHuman: e.needsHuman,
    }).length === 0;
  return ok ? e : null;
}

/**
 * Comments as `gh issue view --json comments` prints them, as the REST API lists them (pages
 * from `gh api --paginate --slurp` too), or as plain strings.
 * @param {any} json
 * @returns {Comment[]}
 */
export function readComments(json) {
  const pages = Array.isArray(json) && json.length > 0 && json.every(Array.isArray);
  const list = pages ? json.flat() : Array.isArray(json) ? json : json?.comments;
  if (!Array.isArray(list)) {
    throw new UsageError(
      'comments must be a JSON list, or {"comments": [...]} as `gh issue view --json comments` prints it',
    );
  }
  return list.map((c) =>
    typeof c === 'string'
      ? { body: c }
      : {
          body: String(c?.body ?? ''),
          author:
            c?.author?.login ??
            c?.user?.login ??
            (typeof c?.author === 'string' ? c.author : undefined),
        },
  );
}

/**
 * Where Operate stands this week, from the log's comments (oldest first).
 * @param {Comment[]} comments
 * @param {Options} options
 * @returns {State}
 */
export function state(comments, { now, trust = [], weekly = WEEKLY_AGENT_CALLS }) {
  const limit = Math.floor(weekly * OPERATE_SHARE);
  const threshold = Math.max(0, limit - FIX_RUN_CALLS);
  const trusted = trust.map((t) => t.toLowerCase());
  const marked = comments.filter((c) => ENTRY.test(c.body));
  const entries = marked
    .filter((c) => !trusted.length || (c.author && trusted.includes(c.author.toLowerCase())))
    .map((c) => parseEntry(c.body))
    .filter((e) => e !== null);
  const last = entries.at(-1) ?? null;
  const week = weekOf(now);
  const weekCalls = last && last.week === week ? last.weekCalls : 0;
  return {
    week,
    weekCalls,
    limit,
    threshold,
    mode: weekCalls > threshold ? 'triage-only' : 'full',
    cursor: last?.cursor ?? null,
    last,
    entries: entries.length,
    ignored: marked.length - entries.length,
  };
}

/** @param {string} text */
const escapeHtml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** @param {number[]} numbers */
const refs = (numbers) => numbers.map((n) => `#${n}`).join(', ');

/**
 * The comment that records a run: a hidden marker the next run reads, then a short summary.
 * @param {Run} run
 * @param {Comment[]} comments  the log's comments so far
 * @param {Options} options
 * @returns {Posted}
 */
export function entry(run, comments, options) {
  const errors = checkRun(run);
  if (errors.length) throw new UsageError(`invalid run: ${errors.join('; ')}`);
  const before = state(comments, options);
  const at = options.now.toISOString();
  /** @type {Entry} */
  const record = {
    v: 1,
    kind: run.kind,
    at,
    cursor: run.cursor ?? at,
    week: before.week,
    calls: run.calls,
    weekCalls: before.weekCalls + run.calls,
    mode: run.mode ?? before.mode,
    triaged: (run.triaged ?? []).map((t) => ({ issue: t.issue, class: t.class })),
    prs: run.prs ?? [],
    needsHuman: run.needsHuman ?? [],
  };
  const markdown = `<!-- factory:operate-log ${JSON.stringify(record)} -->`;
  const next = state([...comments, { body: markdown, author: options.trust?.[0] }], options);
  const title = { daily: 'Daily run', issue: 'Issue run', manual: 'Manual run' }[record.kind];
  const lines = [
    `**${title}** · ${londonTime(options.now)} (London) · ${record.calls} agent call${record.calls === 1 ? '' : 's'} · this week ${record.weekCalls} of ${next.limit}`,
    '',
    record.triaged.length
      ? `- Triaged: ${record.triaged.map((t) => `#${t.issue} (${t.class})`).join(', ')}`
      : '- Nothing new to triage.',
  ];
  if (record.mode === 'triage-only') lines.push('- Ran triage only: the week was over budget.');
  if (record.prs.length) lines.push(`- Draft hotfix PRs: ${refs(record.prs)}`);
  if (record.needsHuman.length) lines.push(`- Needs you: ${refs(record.needsHuman)}`);
  for (const note of run.notes ?? []) lines.push(`- ${escapeHtml(note.trim())}`);
  lines.push(
    next.mode === 'triage-only'
      ? `- Next run: triage only, since this week is over ${next.threshold} of ${next.limit} calls.`
      : '- Next run: triage and fixes.',
  );
  return { entry: record, markdown: `${markdown}\n${lines.join('\n')}\n`, next };
}

const USAGE = `usage: node operate-log.mjs state [--comments <file>] [--trust <logins>] [--now <iso>]
       node operate-log.mjs entry --run <file|-> [--comments <file>] [--trust <logins>] [--now <iso>]
  state  prints JSON: {week, weekCalls, limit, threshold, mode, cursor, last, entries, ignored}.
  entry  prints the comment to post on the operate-log issue: a hidden marker, then a summary.
         --run is what this run did: {kind, calls, mode?, cursor?, triaged?, prs?, needsHuman?, notes?}.
  --comments  the log issue's comments as JSON (gh issue view <n> --json comments, or the REST
              list). Without it, there are no earlier runs.
  --trust     comma-separated logins whose entries count; others are ignored.
  --weekly    a week's allowance in agent calls (default ${WEEKLY_AGENT_CALLS}).
exit codes: 0 done, 2 bad usage or invalid input`;

/** @param {string} path */
function readJson(path) {
  const text = readFileSync(path === '-' ? 0 : path, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageError(`${path === '-' ? 'stdin' : path} isn't JSON`);
  }
}

/** @param {string[]} argv */
export function main(argv = process.argv.slice(2)) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        comments: { type: 'string' },
        run: { type: 'string' },
        trust: { type: 'string' },
        now: { type: 'string' },
        weekly: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    const [command] = positionals;
    if (
      values.help ||
      !command ||
      !['state', 'entry'].includes(command) ||
      positionals.length > 1
    ) {
      process.stderr.write(`${USAGE}\n`);
      return values.help ? 0 : 2;
    }
    if (values.comments === '-' && values.run === '-') {
      throw new UsageError('only one of --comments and --run can read stdin');
    }
    const when = values.now ?? (process.env.FACTORY_NOW || undefined);
    const now = when === undefined ? new Date() : new Date(when);
    if (Number.isNaN(now.getTime())) throw new UsageError(`${when} isn't a time`);
    const weekly = values.weekly === undefined ? WEEKLY_AGENT_CALLS : Number(values.weekly);
    if (!Number.isInteger(weekly) || weekly <= 0)
      throw new UsageError('--weekly must be a whole number');
    const trust = (values.trust ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const comments = values.comments ? readComments(readJson(values.comments)) : [];
    const options = { now, trust, weekly };
    if (command === 'state') {
      process.stdout.write(`${JSON.stringify(state(comments, options), null, 2)}\n`);
      return 0;
    }
    if (!values.run) throw new UsageError('entry needs --run <file|->');
    process.stdout.write(entry(readJson(values.run), comments, options).markdown);
    return 0;
  } catch (err) {
    if (
      err instanceof UsageError ||
      /** @type {any} */ (err)?.code?.startsWith?.('ERR_PARSE_ARGS')
    ) {
      process.stderr.write(`operate-log: ${/** @type {Error} */ (err).message}\n`);
      return 2;
    }
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}

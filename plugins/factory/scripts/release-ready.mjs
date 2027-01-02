#!/usr/bin/env node
// @ts-check
// Marks the release PR ready for review once it may be merged, and not before (docs/adr/0015-draft-until-ready.md):
// develop is what Verify checked, every check on it has passed, and no setup step is open. Run it as a background shell
// command: it waits for the checks. Whatever it can't read leaves the PR as it is.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checksAt } from './lib/gh-rest.mjs';
import { GitHubUnavailableError, ghJson } from './lib/gh.mjs';
import { ledger } from './lib/ledger-cli.mjs';
import { judgeChecks } from './lib/merge.mjs';
import {
  fetchDevelop,
  isVerified,
  makeDraft,
  openSteps,
  readPull,
  setDraft,
  setupAt,
  verifiedSha,
} from './lib/release-pr.mjs';
import { ledgerOf } from './lib/removals.mjs';
import { sleepSync } from './lib/sleep.mjs';

const USAGE = `usage: node release-ready.mjs <pr> [--timeout <minutes>] [--interval <seconds>]
  Waits for the release PR's checks, then marks it ready for review if nothing holds it.
  --timeout   how long to wait for the checks (default 30)
  --interval  seconds between reads while waiting (default 30)
Prints JSON: {ok, pr, state, detail, open}. open lists the setup steps that aren't done:
  {id, why, waitsFor, gives, do, link, see}.
exit codes and states: 0 ready, 1 checks (one failed, or hasn't passed in time) or moved (develop isn't what Verify
  checked, or main conflicts with it), 2 bad usage, 3 setup (a step is open), 4 unreadable, 5 press (GitHub won't mark it ready from here, so the
  owner presses "Ready for review")`;

/** @typedef {'ready' | 'checks' | 'moved' | 'setup' | 'unreadable' | 'press'} State */
/** @typedef {{ state: State, detail: string, open: import('./lib/release-pr.mjs').OpenStep[] }} Answer */
/** @typedef {import('./lib/release-pr.mjs').ReleasePull} ReleasePull */

/** @type {Record<State, number>} */
const EXIT = { ready: 0, checks: 1, moved: 1, setup: 3, unreadable: 4, press: 5 };
/** Failed reads in a row before giving up. */
const TRIES = 3;
/**
 * How often every check must be seen to have passed while none of them was started by a PR. develop's own checks are there
 * first, and those of a PR that was just opened come a little later. Some products have none of those.
 */
const LOOKS = 3;
/** How often the PR may change while it's looked at, before giving up. */
const CHANGES = 5;

/** @param {string} path */
const get = (path) => ghJson(['api', path]);
const short = (/** @type {string} */ sha) => sha.slice(0, 7);

/**
 * Looks at everything once, and marks the PR ready if all of it allows that.
 * @param {{ repo: string, pr: number, seen: { passed: number, setup: Map<string, import('./lib/release-pr.mjs').Setup>, open?: boolean, marked?: boolean } }} on
 *   seen: what was found so far. open: it can be merged, since it isn't a draft · marked: this run asked GitHub to mark it
 *   ready, and hasn't seen since that it's a draft
 * @returns {{ answer: Answer } | { late: Answer } | { again: true }}
 *   late: what to say if it's still so when the time is up · again: something changed meanwhile, so look at once
 */
function look({ repo, pr, seen }) {
  const pull = readPull(repo, pr);
  seen.open = pull.release && pull.state === 'open' && !pull.draft;
  const develop = fetchDevelop();
  /** @param {State} state @param {string} detail @param {Answer['open']} [open] */
  const say = (state, detail, open = []) => ({ answer: { state, detail, open } });
  if (!pull.release)
    return say('unreadable', `PR #${pr} isn't a release PR, from develop into main`);
  if (pull.state !== 'open')
    return say(
      'unreadable',
      `PR #${pr} ${pull.state === 'merged' ? 'was merged' : 'is closed'}, so there is nothing to mark ready`,
    );

  const verified = verifiedSha(pull.body);
  if (!verified) return say('moved', `PR #${pr} doesn't say which commit Verify checked`);
  if (!isVerified(verified, develop))
    return say('moved', `develop is at ${short(develop)}, and Verify checked ${short(verified)}`);

  const setup = seen.setup.get(develop) ?? setupAt(repo, develop);
  seen.setup.set(develop, setup);
  const open = openSteps(pull.body, setup);
  /** @param {State} state @param {string} detail */
  const wait = (state, detail) => {
    seen.passed = 0;
    return { late: { state, detail, open } };
  };
  if (pull.head !== develop)
    return wait(
      'unreadable',
      `GitHub shows PR #${pr} at ${short(pull.head)}, and develop is at ${short(develop)}`,
    );
  if (pull.mergeable === false)
    return say('moved', `main has changes that conflict with PR #${pr}, so it can't be merged`);

  const checks = checksAt(get, `repos/${repo}`, develop, { newest: true });
  const { state, reason } = judgeChecks(checks);
  if (state === 'failed') return say('checks', `PR #${pr}: ${reason}`, open);
  if (state !== 'passed') return wait('checks', `PR #${pr}: ${reason}`);
  if (pull.mergeable === null)
    return wait('unreadable', `GitHub hasn't worked out whether PR #${pr} can be merged`);
  seen.passed += 1;
  if (!checks.some((c) => /^pull_request/.test(c.event ?? '')) && seen.passed < LOOKS)
    return { late: { state: 'checks', detail: `PR #${pr}: its own checks haven't begun`, open } };
  if (open.length)
    return say(
      'setup',
      `${open.length} setup step(s) still open: ${open.map((s) => (s.id ? `${s.id} (${s.why})` : s.why)).join('; ')}`,
      open,
    );

  // All of that took time. What is marked ready must still be what was looked at.
  const same = (/** @type {ReleasePull} */ now) =>
    now.state === 'open' &&
    now.release &&
    now.head === pull.head &&
    now.body === pull.body &&
    now.mergeable !== false &&
    fetchDevelop() === develop;
  const now = readPull(repo, pr);
  // Without a word on conflicts any more, main has just moved.
  if (!same(now) || now.mergeable === null) return { again: true };
  const good = `PR #${pr} can be merged: ${short(develop)} is what Verify checked, and its checks passed`;
  if (!now.draft) return say('ready', good);
  seen.marked = true;
  const { pull: after, why } = setDraft(repo, pr, false);
  if (after.draft) seen.marked = false;
  if (!same(after)) {
    // It moved in that very moment.
    makeDraft(repo, pr);
    seen.marked = false;
    return { again: true };
  }
  if (why)
    return say(
      'press',
      `nothing holds PR #${pr}, but GitHub won't mark it ready from here (${why}): press "Ready for review" on it`,
    );
  return say('ready', good);
}

/**
 * Makes the PR a draft again after this run marked it ready, since that may no longer hold. It asks without reading the
 * PR first: reading may be what fails.
 * @param {string} repo @param {number} pr @param {number} pauseMs
 * @returns {string} how that went, for the owner
 */
function takeBack(repo, pr, pauseMs) {
  for (let left = TRIES - 1; ; left -= 1) {
    try {
      const { pull, why } = setDraft(repo, pr, true);
      if (pull.state !== 'open') return '';
      if (!why) return 'This run had marked it ready, and made it a draft again';
    } catch (err) {
      if (!(err instanceof GitHubUnavailableError)) throw err;
    }
    if (left === 0)
      return "This run marked it ready and couldn't take that back. It may be ready for review, so it could be merged all the same";
    sleepSync(pauseMs);
  }
}

/** @param {{ repo: string, pr: number, minutes: number, intervalMs: number }} options @returns {Answer} */
function settle({ repo, pr, minutes, intervalMs }) {
  const until = Date.now() + minutes * 60_000;
  /** @type {Parameters<typeof look>[0]['seen']} */
  const seen = { passed: 0, setup: new Map() };
  // Older versions opened it ready, and its owner can press the button early.
  const note = (/** @type {Answer} */ answer) => {
    if (answer.state === 'ready' || answer.state === 'press') return answer;
    const more = seen.marked
      ? takeBack(repo, pr, Math.min(intervalMs, 10_000))
      : seen.open
        ? "It isn't a draft, so it could be merged all the same"
        : '';
    return more ? { ...answer, detail: `${answer.detail}. ${more}` } : answer;
  };
  let changes = 0;
  for (let failures = 0; ;) {
    try {
      const found = look({ repo, pr, seen });
      failures = 0;
      if ('again' in found) {
        changes += 1;
        if (changes < CHANGES) continue;
        const detail = `PR #${pr} keeps changing while it's looked at`;
        return note({ state: 'unreadable', detail, open: [] });
      }
      if ('answer' in found) return note(found.answer);
      if (Date.now() >= until)
        return note({ ...found.late, detail: `${found.late.detail}, after ${minutes} minutes` });
      sleepSync(Math.min(intervalMs, Math.max(until - Date.now(), 0)));
    } catch (err) {
      failures += 1;
      const detail = err instanceof Error ? err.message : String(err);
      if (!(err instanceof GitHubUnavailableError) || failures >= TRIES)
        return note({ state: 'unreadable', detail, open: [] });
      process.stderr.write(`release-ready: ${detail}: trying again\n`);
      sleepSync(Math.min(intervalMs, 10_000));
    }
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
        timeout: { type: 'string', default: '30' },
        interval: { type: 'string', default: '30' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  const number = (/** @type {string} */ text) =>
    /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
  const minutes = number(values.timeout);
  const interval = number(values.interval);
  if (
    values.help ||
    positionals.length !== 1 ||
    !/^[1-9]\d*$/.test(positionals[0]) ||
    Number.isNaN(minutes) ||
    !(interval > 0)
  ) {
    process.stderr.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  const pr = Number(positionals[0]);
  /** @type {Answer} */
  let answer;
  try {
    const { repo } = ledgerOf();
    answer = settle({ repo, pr, minutes, intervalMs: interval * 1000 });
  } catch (err) {
    const detail = `PR #${pr} can't be checked: ${/** @type {Error} */ (err).message}`;
    answer = { state: 'unreadable', detail, open: [] };
  }
  const { state, detail, open } = answer;
  if (state === 'ready' || state === 'press') {
    const warning = ledger(['gate', 'gate2', 'pending', '--pr', String(pr)]);
    if (warning) process.stderr.write(`release-ready: ${warning}\n`);
  }
  process.stdout.write(
    `${JSON.stringify({ ok: state === 'ready', pr, state, detail, open }, null, 2)}\n`,
  );
  return EXIT[state];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

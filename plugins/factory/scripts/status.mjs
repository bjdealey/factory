#!/usr/bin/env node
// @ts-check
// /factory:status (SPEC-foundation): where the product is in the pipeline, and the one next
// action. Read-only. It reads the ledger, plus two read-only gh calls for open factory:* PRs
// and issues; when gh fails it says so and shows the ledger alone.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { whereAdoption } from './lib/adoption.mjs';
import { GitHubUnavailableError, ghJson } from './lib/gh.mjs';
import { originRepo } from './lib/gh-rest.mjs';
import { validateLedger } from './lib/ledger-core.mjs';
import { publishedSince } from './lib/rebuild.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';
import { findPluginSkill } from './lib/plugin.mjs';
import { ProductError } from './lib/product.mjs';
import { agentCallsThisWeek, commandSkill, issueCounts, nextAction } from './lib/summary.mjs';

/** @typedef {import('./lib/ledger-core.mjs').Ledger} Ledger */
/** @typedef {import('./lib/ledger-core.mjs').Gate} Gate */
/** @typedef {{ number: number, title: string, url: string, labels: string[] }} OpenItem */
/**
 * @typedef {{ unavailable: false, prs: OpenItem[], issues: OpenItem[] }
 *   | { unavailable: true, reason: string }} GitHubView
 */

const USAGE = `usage: node status.mjs [--json] [--offline]
  --json      machine-readable output (the resume skill reads it)
  --offline   don't call GitHub; show the ledger only
exit codes: 0 ok, 1 no usable ledger or bad usage`;

const SCHEMA = JSON.parse(
  readFileSync(new URL('../schemas/ledger.schema.json', import.meta.url), 'utf8'),
);
const LISTED = 5;
const NO_LEDGER =
  'No factory ledger here. /factory:resume rebuilds it from GitHub; /factory:start begins a new product.';

/**
 * @param {string} path
 * @returns {{ ledger: Ledger } | { problem: string }}
 */
function loadLedger(path) {
  if (!existsSync(path)) return { problem: NO_LEDGER };
  let value;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { problem: `${path} isn't valid JSON. /factory:resume rebuilds it from GitHub.` };
  }
  const errors = validateLedger(SCHEMA, value);
  if (errors.length > 0) {
    return {
      problem: `${path} doesn't match the ledger schema (${errors[0]}). /factory:resume rebuilds it from GitHub.`,
    };
  }
  return { ledger: value };
}

/**
 * Open PRs and issues that carry a factory:* label.
 * @param {string} checkout
 * @returns {GitHubView}
 */
function openOnGitHub(checkout) {
  const list = (/** @type {'pr' | 'issue'} */ kind, /** @type {string} */ limit) =>
    /** @type {{ number: number, title: string, url: string, labels: { name: string }[] }[]} */ (
      ghJson(
        [kind, 'list', '--state', 'open', '--limit', limit, '--json', 'number,title,url,labels'],
        {
          cwd: checkout,
        },
      )
    )
      .map((item) => ({
        number: item.number,
        title: item.title,
        url: item.url,
        labels: item.labels
          .map((label) => label.name)
          .filter((name) => name.startsWith('factory:')),
      }))
      .filter((item) => item.labels.length > 0);
  try {
    return { unavailable: false, prs: list('pr', '100'), issues: list('issue', '200') };
  } catch (err) {
    if (err instanceof GitHubUnavailableError) return { unavailable: true, reason: err.message };
    throw err;
  }
}

/**
 * Whether a release has been published since a block on a failed release: then the failed one was run again, or replaced, and the
 * block is over. The ledger doesn't know until it's rebuilt.
 * @param {Ledger} ledger @param {string} checkout
 */
function releasedSinceBlock({ blocked, repo }, checkout) {
  if (blocked?.resumeStage !== 'gate2') return false;
  try {
    const releases = ghJson(
      ['release', 'list', '--repo', repo, '--limit', '10', '--json', 'tagName,isDraft,publishedAt'],
      { cwd: checkout },
    );
    return publishedSince(releases, blocked.since);
  } catch (err) {
    if (err instanceof GitHubUnavailableError) return false;
    throw err;
  }
}

/** What each state of an adoption is called here. */
const ADOPTING = {
  open: 'its PR is open',
  closed: 'its PR was closed',
  merged: 'its PR merged',
  define: 'ready for Define',
};

/**
 * Where the adoption of this repo is, without a ledger: null when it isn't being adopted, or why GitHub couldn't say.
 * @param {string} checkout
 */
function adoptionReport(checkout) {
  try {
    const repo = originRepo(checkout, process.env);
    const { state, pr, next } = whereAdoption(repo, { cwd: checkout });
    if (state === 'none' || state === 'past') return null;
    return { repo, adoption: ADOPTING[state], state, pr, next };
  } catch (err) {
    // With no origin, no repo is being added to anything.
    if (/no GitHub repo|isn't a GitHub repo/.test(String(err))) return null;
    if (err instanceof GitHubUnavailableError || err instanceof ProductError)
      return `GitHub couldn't be checked, so whether this repo is being added to the factory isn't known (${err.message}).`;
    throw err;
  }
}

/**
 * The plugin skill behind a command, and whether this version has it yet.
 * @param {string | null} command
 */
function describeCommand(command) {
  const target = command ? commandSkill(command) : null;
  const available = target ? findPluginSkill(target.skill) !== null : null;
  return {
    skill: target ? `factory:${target.skill}` : null,
    args: target ? target.args : null,
    available,
    availableFrom: available === false && target ? target.task : null,
  };
}

/**
 * Everything status shows, as data (the --json output). `retry`, set only while blocked, is
 * the command /factory:resume hands back to once the cause is fixed: the one that runs the
 * stage the block interrupted, which checks its own preconditions first.
 * @param {Ledger} ledger
 * @param {GitHubView | null} github null when --offline
 * @param {string} now
 * @param {boolean} over whether a release since the block says that it's over
 */
function buildReport(ledger, github, now, over) {
  const next = over
    ? {
        who: /** @type {const} */ ('you'),
        text: 'A release has been published since, so this block is over. Run /factory:resume to bring this up to date.',
        command: '/factory:resume',
        url: null,
      }
    : nextAction(ledger);
  const retryCommand = ledger.blocked
    ? nextAction({ ...ledger, stage: ledger.blocked.resumeStage, blocked: null }).command
    : null;
  /** @type {Record<string, number>} */
  const counts = {};
  for (const issue of ledger.issues) counts[issue.state] = (counts[issue.state] ?? 0) + 1;
  return {
    product: ledger.product,
    repo: ledger.repo,
    stage: ledger.stage,
    gates: { gate1: ledger.gates.gate1 ?? null, gate2: ledger.gates.gate2 ?? null },
    blocked: ledger.blocked ?? null,
    release: ledger.release ?? null,
    issues: { total: ledger.issues.length, byState: counts },
    lastRuns: (ledger.runs ?? []).slice(-3).reverse(),
    agentCallsLast7Days: agentCallsThisWeek(ledger, now),
    github,
    next: { ...next, ...describeCommand(next.command) },
    retry: retryCommand ? { command: retryCommand, ...describeCommand(retryCommand) } : null,
  };
}

/**
 * @param {Gate | null} gate
 * @returns {string}
 */
function describeGate(gate) {
  if (!gate) return 'not reached';
  return `${gate.state}, PR #${gate.pr}${gate.at ? `, ${gate.at.slice(0, 10)}` : ''}`;
}

/**
 * @param {string} iso
 * @returns {string}
 */
function minute(iso) {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/**
 * @param {ReturnType<typeof buildReport>} report
 * @param {Ledger} ledger
 * @returns {string[]}
 */
function formatReport(report, ledger) {
  const pad = (/** @type {string} */ label) => `${label}:`.padEnd(18);
  const lines = [`${report.product} (${report.repo}), stage: ${report.stage}`];
  lines.push(`${pad('Gate 1, spec')}${describeGate(report.gates.gate1)}`);
  lines.push(`${pad('Gate 2, release')}${describeGate(report.gates.gate2)}`);
  if (report.release) lines.push(`${pad('Released')}${report.release.tag}`);
  if (report.blocked) {
    const issue = report.blocked.issue ? `issue #${report.blocked.issue}, ` : '';
    lines.push(
      `${pad('Blocked')}${report.blocked.reason} (${issue}since ${report.blocked.since.slice(0, 10)}; resumes at ${report.blocked.resumeStage})`,
    );
  }
  const counts = issueCounts(ledger);
  lines.push(
    `${pad('Issues')}${counts ? `${counts} (${report.issues.total} in total)` : 'none yet'}`,
  );

  const github = report.github;
  if (!github) {
    lines.push(`${pad('On GitHub')}not checked (--offline)`);
  } else if (github.unavailable) {
    lines.push(
      `${pad('On GitHub')}couldn't check, so this shows the ledger only (${github.reason})`,
    );
  } else {
    lines.push(
      `${pad('On GitHub')}${github.prs.length} open PR(s) and ${github.issues.length} open issue(s) labelled factory:*`,
    );
    for (const [kind, items] of /** @type {const} */ ([
      ['PR', github.prs],
      ['issue', github.issues],
    ])) {
      for (const item of items.slice(0, LISTED)) {
        lines.push(
          `${' '.repeat(18)}${kind} #${item.number} ${item.title} [${item.labels.join(', ')}]`,
        );
      }
      if (items.length > LISTED)
        lines.push(`${' '.repeat(18)}…and ${items.length - LISTED} more ${kind}s`);
    }
  }

  if (report.lastRuns.length === 0) {
    lines.push(`${pad('Last runs')}none yet`);
  } else {
    report.lastRuns.forEach((run, index) => {
      const span = `${minute(run.startedAt)}${run.endedAt ? ` to ${minute(run.endedAt)}` : ''} UTC`;
      const note = run.note ? `: ${run.note}` : '';
      lines.push(
        `${index === 0 ? pad('Last runs') : ' '.repeat(18)}${run.id} ${run.status}, ${run.agentCalls} agent calls, ${span}${note}`,
      );
    });
  }
  lines.push(`${pad('Agent calls, 7d')}${report.agentCallsLast7Days}`);

  const next = report.next;
  const who = { you: 'You', claude: 'Claude', nobody: 'Nobody' }[next.who];
  lines.push(`${pad(`Next (${who})`)}${next.text}${next.url ? ` ${next.url}` : ''}`);
  if (next.command) {
    const pending = next.available === false ? ` (arrives with ${next.availableFrom})` : '';
    lines.push(`${pad('Command')}${next.command}${pending}`);
  }
  return lines;
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { json: { type: 'boolean' }, offline: { type: 'boolean' } },
      allowPositionals: false,
    }));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n${USAGE}\n`);
    return 1;
  }
  const factoryDir = resolveFactoryDir(process.cwd(), process.env);
  const loaded = loadLedger(join(factoryDir, 'ledger.json'));
  if ('problem' in loaded && loaded.problem === NO_LEDGER && !values.offline) {
    const adopting = adoptionReport(dirname(factoryDir));
    if (typeof adopting === 'string') loaded.problem += ` ${adopting}`;
    else if (adopting) {
      const { repo, adoption, state, pr, next } = adopting;
      const lines = [
        `${repo}, being added to the factory: ${adoption}`,
        `Next (${next.who === 'you' ? 'You' : 'Claude'}): ${next.text}${next.url ? ` ${next.url}` : ''}`,
        ...(next.command ? [`Command: ${next.command}`] : []),
      ];
      const json = {
        repo,
        adoption: state,
        pr,
        next: { ...next, ...describeCommand(next.command) },
      };
      process.stdout.write(
        values.json ? `${JSON.stringify(json, null, 2)}\n` : `${lines.join('\n')}\n`,
      );
      return 0;
    }
  }
  if ('problem' in loaded) {
    if (values.json) process.stdout.write(`${JSON.stringify({ error: loaded.problem })}\n`);
    else process.stdout.write(`${loaded.problem}\n`);
    return 1;
  }
  const github = values.offline ? null : openOnGitHub(dirname(factoryDir));
  const now = process.env.FACTORY_NOW || new Date().toISOString();
  const over =
    !!github && !github.unavailable && releasedSinceBlock(loaded.ledger, dirname(factoryDir));
  const report = buildReport(loaded.ledger, github, now, over);
  process.stdout.write(
    values.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : `${formatReport(report, loaded.ledger).join('\n')}\n`,
  );
  return 0;
}

process.exitCode = main(process.argv.slice(2));

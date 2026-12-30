#!/usr/bin/env node
// @ts-check
// What /factory:build checks and launches (SPEC-build, "Preconditions"). Read-only: it reads
// the ledger, GitHub and this checkout, then prints the checks and the args object for the
// factory:build-workflow workflow. GitHub is the source of truth for which issues are left.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ESTIMATES } from './budget.mjs';
import { readRuns, usedByRuns } from './lib/build-runs.mjs';
import { ApprovalError, readApproval } from './lib/cycle.mjs';
import { GitHubUnavailableError, ghJson } from './lib/gh.mjs';
import { usesRest } from './lib/gh-rest.mjs';
import { trackAllBranches } from './lib/origin.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';
import { GH, PLUGIN_ROOT } from './lib/plugin.mjs';
import { UNREAD } from './lib/protection.mjs';
import { newestSyncRun, syncDevelopFix } from './lib/sync-develop.mjs';
import { parseTaskIssue } from './lib/task-issue.mjs';
import { UsageError } from './lib/ledger-core.mjs';
import { leastCalls, planWaves } from './lib/waves.mjs';

const USAGE = `usage: node build-plan.mjs [--max-agent-calls <n>] [--max-parallel <n>]
  Run it in the product repo. Prints JSON: {ok, checks, args, waves, skipped, blocked, fixups,
  budget}, and warnings when a cloud session can't read something.
exit codes: 0 ready to launch, 1 a check failed, 2 bad usage, 3 nothing left to build,
            4 GitHub unreachable`;

const BIN = dirname(fileURLToPath(import.meta.url));
const CLOSES = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi;
/** Git for Windows stops when $GIT_DIR is longer than this (PATH_MAX 260, less 40). */
const WINDOWS_GIT_DIR_MAX = 220;
/** Room for a worktree's name, such as worktree-wf_91d546cc-885-1, in .git/worktrees/. */
const WORKTREE_NAME = 40;

/**
 * @typedef {{ ok: boolean, detail: string, warnings?: string[], unread?: boolean, steps?: string }} Probe
 * @typedef {{ number: number, title: string, state: string, labels: { name: string }[], body: string }} GhIssue
 * @typedef {{ number: number, state: string, headRefName: string, body: string, isDraft?: boolean, createdAt?: string }} GhPr
 * @typedef {{ status: string, conclusion: string, url: string }} GhRun
 *
 * @typedef {object} Facts
 * @property {string} repo
 * @property {{ state: string, pr: number | null } | null} gate1 from the ledger
 * @property {boolean} gate1Merged the spec PR is merged on GitHub
 * @property {Probe} guard
 * @property {number} mainAhead commits on main that develop lacks
 * @property {import('./lib/sync-develop.mjs').SyncRun | null} [syncDevelop] the newest sync-develop run, read when main is ahead
 * @property {string} [platform] process.platform
 * @property {number} [worktreeGitDir] how long a Build worktree's git folder would be
 * @property {boolean} [gitIdentity] git can name a commit's author here
 * @property {GhRun | null} developCi the newest ci run on develop
 * @property {Probe} protection
 * @property {Probe} skills
 * @property {GhIssue[]} issues every factory:task issue
 * @property {GhPr[]} prs PRs into develop
 * @property {{ approved: number | null, runs: import('./lib/build-runs.mjs').RecordedRun[], error?: string, runsUnread?: boolean }} [spending]
 *   the agent calls the spec PR approved, and this cycle's Build runs. `error` when either is
 *   there but can't be used; `runsUnread` when it's the runs, without which no run can start
 *
 * @typedef {{ id: string, ok: boolean, detail: string, fix: string }} Check
 */

/**
 * Turns what was read into checks and the workflow's args. Pure.
 * @param {Facts} facts
 * @param {{ plugin: string, maxAgentCalls: number | null, maxParallel: number, now: string }} options
 *   maxAgentCalls: the limit the owner gave for this run, if they did
 */
export function assess(facts, { plugin, maxAgentCalls, maxParallel, now }) {
  const repo = facts.repo;
  /** @type {Check[]} */
  const checks = [];
  /** @param {string} id @param {boolean} ok @param {string} detail @param {string} fix */
  const check = (id, ok, detail, fix) => checks.push({ id, ok, detail, fix: ok ? '' : fix });

  check(
    'guard',
    facts.guard.ok,
    facts.guard.detail,
    'Open a new Claude Code session in the product folder and run /factory:build there: the guard only loads in a session started inside the product repo.',
  );
  // Build's agents each work in a git worktree; on Windows a deep checkout makes git refuse them.
  const gitDir = facts.worktreeGitDir ?? 0;
  check(
    'worktree-path',
    facts.platform !== 'win32' || gitDir <= WINDOWS_GIT_DIR_MAX,
    `a worktree's git folder here would be about ${gitDir} characters; Git for Windows stops above ${WINDOWS_GIT_DIR_MAX}`,
    `This folder's path is too long for Build's worktrees. Clone the repo somewhere short, such as git clone https://github.com/${repo}.git C:\\code\\${repo.split('/')[1]}, then open a new Claude Code session in that folder and run /factory:resume there.`,
  );
  check(
    'git-identity',
    facts.gitIdentity !== false,
    facts.gitIdentity === false
      ? "git has no author name and email here, so Build's agents can't commit"
      : 'git has an author here',
    'Give git an author in your own terminal: git config --global user.name "<your name>" and git config --global user.email "<your GitHub noreply address, <id>+<login>@users.noreply.github.com, from github.com/settings/emails>". The noreply address keeps your own email out of public repos (GitHub refuses pushes that would publish it, if you\'ve turned that on). Then run /factory:build again.',
  );
  const gate1 = facts.gate1;
  check(
    'gate1',
    gate1?.state === 'passed' && facts.gate1Merged,
    gate1?.state === 'passed'
      ? facts.gate1Merged
        ? `spec PR #${gate1.pr} merged`
        : `the ledger says gate 1 passed, but spec PR #${gate1.pr} isn't merged on GitHub`
      : `gate 1 is ${gate1?.state ?? 'not started'}`,
    'Merge the spec PR (gate 1) first; /factory:start --wait picks it up.',
  );
  check(
    'develop-has-main',
    facts.mainAhead === 0,
    facts.mainAhead === 0
      ? 'develop contains main'
      : `main has ${facts.mainAhead} commit(s) develop lacks`,
    syncDevelopFix(repo, facts.syncDevelop),
  );
  const ci = facts.developCi;
  check(
    'develop-ci',
    ci?.status === 'completed' && ci.conclusion === 'success',
    ci
      ? `ci on develop: ${ci.status === 'completed' ? ci.conclusion : ci.status} (${ci.url})`
      : 'ci has never run on develop',
    ci && ci.status !== 'completed'
      ? `Wait for it: ${GH} run watch ${ci.url.split('/').pop()} --repo ${repo} --exit-status`
      : 'Fix develop until ci is green (a fix PR into develop), then run /factory:build again.',
  );
  check(
    'protection',
    facts.protection.ok,
    facts.protection.detail,
    facts.protection.unread
      ? 'Run /factory:build again once GitHub answers. If it keeps saying this, its reason above is what to fix.'
      : (facts.protection.steps ??
          `Run node "${plugin}/scripts/protect-repo.mjs" ${repo} yourself: Claude doesn't change branch protection.`),
  );
  check(
    'skills',
    facts.skills.ok,
    facts.skills.detail,
    'Run /factory:doctor and install what it lists.',
  );

  // Issues: done ones are closed or have a merged PR into develop; the rest are built if ready.
  /** @type {Map<number, GhPr[]>} */
  const prsByIssue = new Map();
  for (const pr of facts.prs) {
    for (const m of pr.body.matchAll(CLOSES)) {
      const n = Number(m[1]);
      prsByIssue.set(n, [...(prsByIssue.get(n) ?? []), pr]);
    }
  }
  /** @type {number[]} */
  const done = [];
  /** @type {{ number: number, title: string }[]} */
  const blocked = [];
  /** @type {{ issue: number, pr: number, command: string, ifItFails?: string }[]} */
  const fixups = [];
  /** @type {{ number: number, title: string, kind: 'feat' | 'fix', dependsOn: number[], risk: string, areas: string[], pr: number, branch: string }[]} */
  const buildable = [];
  for (const issue of facts.issues) {
    const labels = new Set(issue.labels.map((l) => l.name));
    const linked = prsByIssue.get(issue.number) ?? [];
    const merged = linked.find((pr) => pr.state === 'MERGED');
    const unlabel = `${GH} issue edit ${issue.number} --repo ${repo} --remove-label factory:in-progress`;
    if (issue.state === 'CLOSED') {
      done.push(issue.number);
      // A closed issue still marked in progress (T36: the fixer closed it and left the label).
      if (labels.has('factory:in-progress'))
        fixups.push({ issue: issue.number, pr: merged?.number ?? 0, command: unlabel });
    } else if (merged) {
      done.push(issue.number);
      fixups.push({
        issue: issue.number,
        pr: merged.number,
        command: `${labels.has('factory:in-progress') ? `${unlabel} && ` : ''}${GH} issue close ${issue.number} --repo ${repo} --reason completed --comment "Merged into develop in #${merged.number}; it ships with the next release."`,
      });
    } else if (labels.has('factory:blocked')) {
      blocked.push({ number: issue.number, title: issue.title });
    } else if (labels.has('factory:ready') || labels.has('factory:in-progress')) {
      const open = linked.find((pr) => pr.state === 'OPEN');
      const parsed = parseTaskIssue(issue.body);
      // Blocking an issue turns its PR into a draft, which GitHub won't merge (T36): the issue
      // is ready again, so its PR is too.
      if (open?.isDraft)
        fixups.push({
          issue: issue.number,
          pr: open.number,
          command: `${GH} pr ready ${open.number} --repo ${repo}`,
          ifItFails: `Press "Ready for review" on https://github.com/${repo}/pull/${open.number}`,
        });
      buildable.push({
        number: issue.number,
        title: issue.title,
        // The PR title's conventional-commit type, which release-version.mjs reads to pick the
        // next version: what Verify found, or a bug, is a fix; any other task is a feature.
        kind: labels.has('factory:found-in-verify') || labels.has('bug') ? 'fix' : 'feat',
        dependsOn: parsed.dependsOn,
        risk: riskOf(issue),
        areas: [...labels].filter((l) => l.startsWith('area:')).map((l) => l.slice(5)),
        pr: open?.number ?? 0,
        branch: open?.headRefName ?? '',
      });
    }
  }
  buildable.sort((a, b) => a.number - b.number);
  const plan = planWaves(buildable, { done, blocked: blocked.map((b) => b.number) });
  check(
    'dependencies',
    plan.cycle === null,
    plan.cycle
      ? `dependencies form a cycle: ${plan.cycle.map((n) => `#${n}`).join(' → ')}`
      : `${plan.waves.length} wave(s)`,
    "Edit the issues' Depends on sections so they don't depend on each other in a loop.",
  );

  const budget = budgetFor(facts, {
    given: maxAgentCalls,
    left: buildable.filter((i) => plan.waves.flat().includes(i.number)),
    done,
    prsByIssue,
  });
  // The first wave: nothing later can start without it.
  const first = buildable.filter((i) => plan.waves[0]?.includes(i.number)).map(leastCalls);
  const least = first.length ? Math.min(...first) : 0;
  const { error, runsUnread = false } = facts.spending ?? {};
  const { approved, used, usedIsExact, expected, limit } = budget;
  const about = usedIsExact ? '' : 'about ';
  const more = `run /factory:build --max-agent-calls ${Math.max(expected, least)}`;
  check(
    'budget',
    !runsUnread && (maxAgentCalls !== null || (!error && limit >= least)),
    (maxAgentCalls === null || runsUnread ? error : undefined) ??
      (maxAgentCalls !== null
        ? `you gave this run at most ${limit} agent calls`
        : approved === null
          ? `at most ${limit} agent calls a run, as the spec PR approved no number`
          : `Build may use ${limit} more agent calls: ${approved} approved, ${about}${used} used${limit >= least ? '' : `. The cheapest issue it could start needs at least ${least}`}`),
    error
      ? `Put that right${runsUnread ? '' : `. Or, to allow one run without it, ${more} yourself`}.`
      : `To allow more for one run, ${more} yourself: Claude never raises it.`,
  );

  const args = {
    repo,
    plugin,
    issues: buildable,
    done,
    // Blocked before this run (by a run that was cut off, say): the run still ends blocked, the
    // way the uninterrupted run would have (CP6).
    blocked,
    maxAgentCalls: limit,
    maxParallel,
    reviewRounds: 3,
    fixRounds: 2,
    fixAttempts: 3,
    now,
  };
  const ready = checks.every((c) => c.ok);
  const nothing = ready && plan.waves.length === 0;
  return {
    ok: ready && !nothing,
    nothingToBuild: nothing,
    checks,
    args,
    waves: plan.waves,
    skipped: plan.skipped,
    blocked,
    fixups,
    budget,
    ...(facts.protection.warnings?.length ? { warnings: facts.protection.warnings } : {}),
  };
}

/** An issue's risk: its label, else what its body says, else high. @param {GhIssue} issue */
function riskOf(issue) {
  const label = issue.labels.find((l) => l.name.startsWith('risk:'))?.name.slice(5);
  const risk = label ?? parseTaskIssue(issue.body).risk;
  return risk === 'low' || risk === 'medium' ? risk : 'high';
}

/**
 * What Build may spend in this run, and whether that should finish the issues left.
 * @param {Facts} facts
 * @param {{ given: number | null, left: { risk: string }[], done: number[], prsByIssue: Map<number, GhPr[]> }} run
 */
function budgetFor(facts, { given, left, done, prsByIssue }) {
  const { perIssue } = ESTIMATES;
  const estimate = (/** @type {string} */ risk) =>
    perIssue[/** @type {keyof typeof perIssue} */ (risk)];
  const { approved = null, runs = [], error } = facts.spending ?? {};
  const known = new Map(
    facts.issues.map((issue) => {
      const opened = (prsByIssue.get(issue.number) ?? [])
        .filter((pr) => pr.state !== 'CLOSED')
        .map((pr) => pr.createdAt ?? '')
        .filter(Boolean)
        .sort();
      const { number } = issue;
      const about = { estimate: estimate(riskOf(issue)), done: done.includes(number) };
      return [number, { ...about, prOpenedAt: opened[0] ?? null }];
    }),
  );
  const { used, exact } = usedByRuns(runs, known);
  const expected = Math.ceil(left.reduce((sum, i) => sum + estimate(i.risk), 0) * 1.5);
  const rest = approved === null ? ESTIMATES.maxAgentCalls : Math.max(0, approved - used);
  const limit = given ?? rest;
  const last = runs.at(-1);
  return {
    approved,
    used: error ? null : used,
    usedIsExact: exact && !error,
    expected,
    limit,
    enough: limit >= expected,
    // Cut off, or still going in another session: GitHub can't tell.
    ...(last?.used === null ? { unended: { id: last.id, startedAt: last.startedAt } } : {}),
    ...(error ? { error } : {}),
  };
}

/**
 * What the spec PR approved, and what this cycle's runs used of it.
 * @param {string} repo @param {number} pr
 * @returns {Required<Facts>['spending']}
 */
function readSpending(repo, pr) {
  let runs;
  try {
    runs = readRuns(repo, pr);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    return { approved: null, runs: [], error: err.message, runsUnread: true };
  }
  try {
    return { approved: readApproval(pr, repo)?.buildBudget ?? null, runs };
  } catch (err) {
    if (!(err instanceof ApprovalError)) throw err;
    return { approved: null, runs, error: err.message };
  }
}

/** @param {string[]} argv */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        'max-agent-calls': { type: 'string' },
        'max-parallel': { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  /** @template T @param {string | undefined} text @param {T} fallback */
  const whole = (text, fallback) =>
    text === undefined ? fallback : /^[1-9]\d*$/.test(text) ? Number(text) : NaN;
  const maxAgentCalls = whole(values['max-agent-calls'], null);
  const maxParallel = whole(values['max-parallel'], 6);
  if (values.help || Number.isNaN(maxAgentCalls) || Number.isNaN(maxParallel)) {
    process.stderr.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }

  const ledgerPath = join(resolveFactoryDir(), 'ledger.json');
  if (!existsSync(ledgerPath)) {
    const error =
      'no factory ledger here: run /factory:build in the product repo (or /factory:resume to rebuild the ledger)';
    process.stdout.write(`${JSON.stringify({ ok: false, error })}\n`);
    return 1;
  }
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  const repo = String(ledger.repo);
  const r = ['--repo', repo];
  let facts;
  try {
    // Build's agents branch from origin/develop.
    trackAllBranches();
    const gate1 = ledger.gates?.gate1 ?? null;
    const gate1Merged =
      gate1?.pr != null &&
      ghJson(['pr', 'view', String(gate1.pr), ...r, '--json', 'state']).state === 'MERGED';
    const [developCi = null] = ghJson([
      'run',
      'list',
      ...r,
      '--branch',
      'develop',
      '--workflow',
      'ci.yml',
      '--limit',
      '1',
      '--json',
      'status,conclusion,url',
    ]);
    const mainAhead = Number(ghJson(['api', `repos/${repo}/compare/develop...main`]).ahead_by);
    const commonDir = spawnSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      {
        encoding: 'utf8',
      },
    ).stdout.trim();
    facts = {
      repo,
      ...(gate1Merged ? { spending: readSpending(repo, gate1.pr) } : {}),
      gate1,
      gate1Merged,
      guard: guardProbe(repo),
      mainAhead,
      syncDevelop: mainAhead > 0 ? newestSyncRun(repo) : null,
      platform: process.platform,
      worktreeGitDir: commonDir.length + '/worktrees/'.length + WORKTREE_NAME,
      gitIdentity: spawnSync('git', ['var', 'GIT_AUTHOR_IDENT'], { encoding: 'utf8' }).status === 0,
      developCi,
      protection: probe(
        ['protect-repo.mjs', repo, '--check'],
        'protect-repo --check reported settings to fix',
      ),
      skills: probe(['doctor.mjs', '--json'], 'doctor reported missing skills or tools'),
      issues: ghJson([
        'issue',
        'list',
        ...r,
        '--label',
        'factory:task',
        '--state',
        'all',
        '--limit',
        '500',
        '--json',
        'number,title,state,labels,body',
      ]),
      prs: ghJson([
        'pr',
        'list',
        ...r,
        '--base',
        'develop',
        '--state',
        'all',
        '--limit',
        '500',
        '--json',
        'number,state,headRefName,body,isDraft,createdAt',
      ]),
    };
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ ok: false, error: /** @type {Error} */ (err).message })}\n`,
    );
    return err instanceof GitHubUnavailableError ? 4 : 1;
  }
  const now = process.env.FACTORY_NOW || new Date().toISOString();
  const result = assess(facts, {
    plugin: PLUGIN_ROOT.replace(/[\\/]+$/, ''),
    maxAgentCalls,
    maxParallel,
    now,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.checks.every((c) => c.ok)) return 1;
  return result.nothingToBuild ? 3 : 0;
}

/**
 * Whether this checkout is the product repo with its guard: the session must have started here
 * for the project hooks to load.
 * @param {string} repo
 * @returns {Probe}
 */
export function guardProbe(repo) {
  const git = (/** @type {string[]} */ args) => spawnSync('git', args, { encoding: 'utf8' });
  const top = git(['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return { ok: false, detail: "this folder isn't a git checkout" };
  const root = top.stdout.trim();
  const origin = git(['remote', 'get-url', 'origin']).stdout.trim();
  const name = /github\.com[:/](.+?)(?:\.git)?\/?$/.exec(origin)?.[1] ?? origin;
  if (name.toLowerCase() !== repo.toLowerCase()) {
    return { ok: false, detail: `this checkout is ${name || 'not on GitHub'}, not ${repo}` };
  }
  const settings = join(root, '.claude', 'settings.json');
  const registered =
    existsSync(settings) && readFileSync(settings, 'utf8').includes('.factory/hooks/guard.mjs');
  if (!registered || !existsSync(join(root, '.factory', 'hooks', 'guard.mjs'))) {
    return {
      ok: false,
      detail: "this checkout doesn't register the factory guard in .claude/settings.json",
    };
  }
  return { ok: true, detail: `in ${repo}, with the guard registered` };
}

/**
 * How the user puts protection right in a browser, for a cloud session: they may have no computer with the plugin.
 * @param {string[]} wrong what protect-repo found @param {string} repo
 */
export function browserSteps(wrong, repo) {
  /** @type {{ id: string, browser?: string }[]} */
  const setup = JSON.parse(
    readFileSync(join(PLUGIN_ROOT, 'skills', 'setup', 'setup.json'), 'utf8'),
  );
  // GitHub shows the list only to those who may edit the ruleset, so this says nothing against it.
  const hidden = (/** @type {string} */ line) => / — its bypass list can't be read$/.test(line);
  const steps = /** @type {const} */ ([
    [/^ruleset /, 'protect-repo'],
    [/^environment /, 'production-environment'],
    [/^secret scanning/, 'secret-scanning'],
  ])
    .filter(([pattern]) => wrong.some((line) => pattern.test(line) && !hidden(line)))
    .map(([, id]) => setup.find((step) => step.id === id)?.browser ?? '');
  const again = wrong
    .filter((line) => line.startsWith('ruleset ') && !line.endsWith(' missing') && !hidden(line))
    .map((line) => line.split(' ')[1]);
  const missing = wrong
    .filter((line) => line.startsWith('ruleset ') && line.endsWith(' missing'))
    .map((line) => line.split(' ')[1]);
  const which = [...again, ...missing];
  if (again.length)
    steps.unshift(
      `On https://github.com/{{repo}}/settings/rules, delete ${again.join(' and ')}: it isn't as it should be, and the next step makes it again.`,
    );
  if (which.length === 1)
    steps[again.length ? 1 : 0] +=
      ` Here only ${which[0]} is needed: leave the other one as it is.`;
  for (const line of wrong.filter(hidden))
    steps.push(
      `On https://github.com/{{repo}}/settings/rules, open ${line.split(' ')[1]} and see that its bypass list is empty: this session can't read it.`,
    );
  return `These are the user's to do, in a browser, since Claude doesn't change branch protection. ${steps.map((step, i) => `(${i + 1}) ${step}`).join(' ')}`
    .replaceAll('{{repo}}', repo)
    .trim();
}

/**
 * Runs one of this plugin's read-only checks and reports whether it passed, with what it
 * couldn't read in a cloud session.
 * @param {string[]} args the script and its arguments
 * @param {string} failure
 * @returns {Probe}
 */
export function probe([script, ...args], failure) {
  const result = spawnSync(process.execPath, [join(BIN, script), ...args], { encoding: 'utf8' });
  const warnings = (result.stdout ?? '')
    .split('\n')
    .filter((line) => line.endsWith(UNREAD))
    .map((line) => line.replace(/^\W+/, ''));
  const more = warnings.length ? { warnings } : {};
  if (script === 'protect-repo.mjs' && result.status === 4) {
    return {
      ok: false,
      unread: true,
      detail: `GitHub couldn't be read, so protection isn't known (${(result.stderr ?? '').trim().split('\n')[0]})`,
    };
  }
  if (script === 'protect-repo.mjs' && result.status === 1) {
    const wrong = [...(result.stdout ?? '').matchAll(/^❌ (.*)$/gm)].map((m) => m[1]);
    if (wrong.length)
      return {
        ok: false,
        detail: `${failure}: ${wrong.join('; ')}`,
        ...(usesRest(process.env) && { steps: browserSteps(wrong, args[0]) }),
        ...more,
      };
  }
  return result.status === 0
    ? {
        ok: true,
        detail: `${script.replace('.mjs', '')} passed`,
        ...more,
      }
    : { ok: false, detail: `${failure} (exit ${result.status})`, ...more };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

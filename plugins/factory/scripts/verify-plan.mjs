#!/usr/bin/env node
// @ts-check
// /factory:verify step 1 (SPEC-verify, Preconditions): reads the ledger and GitHub, then decides
// what Verify does next, and for a run prints the verify workflow's args. It waits, without
// spending model tokens, for ci on develop HEAD to finish and for staging to run it (up to 15
// minutes), and then for the product's own test that errors on staging reach Sentry (up to 15 more),
// so run it as a background shell command. It changes nothing but to start that test, and preview
// jobs that GitHub never started. When develop moves on meanwhile, it starts over with the new commit.
//
// A mobile product has no staging: there it waits for ci and the commit's mobile-preview run instead,
// at most 110 minutes in all.
//
// An extension has neither: once ci has passed, preview-extension.mjs builds the commit in a folder here and starts it in Chromium.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { guardProbe, probe } from './build-plan.mjs';
import { untried } from './lib/dossier.mjs';
import { developControls, developDesign } from './lib/develop-design.mjs';
import { readDropped } from './lib/dropped.mjs';
import { currentLoop } from './lib/fix-loop.mjs';
import { GitHubUnavailableError, ghJson } from './lib/gh.mjs';
import { usesRest } from './lib/gh-rest.mjs';
import { trackAllBranches } from './lib/origin.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';
import { sleepSync } from './lib/sleep.mjs';
import {
  checkMobileSentry,
  checkSentry,
  WORKFLOW as SENTRY_WORKFLOW,
} from './lib/staging-sentry.mjs';
import { newestSyncRun, syncDevelopFix } from './lib/sync-develop.mjs';
import { PRODUCT_FILE } from './lib/product.mjs';

const BIN = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(BIN, '..');

const USAGE = `usage: node verify-plan.mjs [--ci-timeout <minutes>] [--staging-timeout <seconds>]
                             [--preview-timeout <seconds>] [--interval <seconds>]
  --ci-timeout  how long to wait for ci on develop HEAD (default 30)
  --staging-timeout  how long to wait for staging to run it (default 900)
  --preview-timeout  for a mobile product, how long to wait for ci and its preview run together
                (default 6600, 110 minutes)
  --interval    seconds between reads while waiting (default 30)
Prints JSON: {ok, next, detail, checks, args, releasePr, buildIssues, blockedIssues}.
  next: verify  run the verify workflow with args
        build   factory:ready or in-progress issues are left: run /factory:build first
        gate2   the release PR is open and describes develop HEAD: wait for Gate 2
        watch   the release PR merged but its release isn't recorded: watch release.yml
        nothing develop has nothing main lacks
        blocked a check failed: each failing check has a fix
exit codes: 0 decided, 1 blocked, 2 bad usage, 4 GitHub unreachable`;

const MIGRATIONS = /(^|\/)(migrations?|drizzle|prisma\/migrations)\//;
/** The release PR's line that names the commit Verify checked, for every kind of product. */
const DOSSIER_SHA = /^- (?:Staging|Preview): .* \(sha ([0-9a-f]{7,40})\)\s*$/m;

/**
 * @typedef {{ ok: boolean, detail: string }} Probe
 * @typedef {{ databaseId: number, headSha: string, status: string, conclusion: string, url: string, event?: string }} GhRun
 * @typedef {{ number: number, title: string, labels: { name: string }[] }} GhIssue
 * @typedef {{ databaseId: number, workflowName: string, status: string, conclusion: string, attempt: number, url: string }} CommitRun
 *
 * @typedef {object} Facts
 * @property {string} repo
 * @property {string[]} platforms
 * @property {{ state: string, pr: number | null, at: string | null } | null} gate1
 * @property {string} stage the ledger's stage, or the one that a block interrupted
 * @property {{ pr: number, merged: boolean } | null} gate2 the ledger's release PR, and whether it merged
 * @property {'running' | 'failed' | 'done' | 'none'} [releaseRun] release.yml's run on that merge, read once it merged
 * @property {boolean} [pending] develop changes files that main lacks
 * @property {boolean} [onlyBumped] develop is the commit the release PR describes, but for its version bump
 * @property {Probe} guard
 * @property {{ number: number, url: string, body: string } | null} releasePr open, develop → main
 * @property {string} developSha
 * @property {number} ahead commits develop has that main lacks
 * @property {number} mainAhead commits main has that develop lacks
 * @property {import('./lib/sync-develop.mjs').SyncRun | null} [syncDevelop] the newest sync-develop run, read when main is ahead
 * @property {GhIssue[]} openTasks open factory:task issues
 * @property {{ body: string, createdAt: string }[]} found every found-in-verify issue
 * @property {string} previousTag
 * @property {string | null} previousAt when it was published; its fix loops don't count
 * @property {string[]} changedSinceTag files changed on develop since previousTag (or main)
 * @property {boolean} devtools the repo's .mcp.json configures chrome-devtools
 * @property {Probe} skills
 * @property {import('./lib/develop-design.mjs').DevelopDesign | { problem: string } | null} [design] the drawn screens on
 *   develop: null when it has none, and a problem when they can't be read
 * @property {import('./lib/design.mjs').Control[]} [controls] what can be pressed, filled in or followed on those screens
 * @property {{ dropped: import('./lib/dropped.mjs').Dropped[], warnings: string[] }} [drops] those that the owner dropped since
 * @property {GhRun | null | undefined} ci ci on develop HEAD; undefined until read
 * @property {{ url: string, ready: boolean, detail: string, seen?: string, problem?: 'network' | 'address' | 'wrong-address' } | null | undefined} preview staging; `wrong-address` when it's certain
 * @property {MobilePreview | null} [app] a mobile product's preview run, read with ci
 * @property {ExtensionPreview} [folder] an extension's preview, read after ci passed
 * @property {boolean} [cloud] this is a cloud session
 * @property {import('./lib/staging-sentry.mjs').SentryCheck} [sentry] undefined until read, once staging runs develop HEAD
 * @property {CommitRun[]} [developRuns] every workflow run on develop HEAD, read with staging
 *
 * @typedef {{ id: string, ok: boolean, detail: string, fix: string }} Check
 */

/** @typedef {{ url: string, ready: boolean, detail: string, flows: import('./preview-mobile.mjs').Flow[], cause?: import('./preview-mobile.mjs').Cause, unread?: boolean }} MobilePreview */

/** @typedef {{ ready: boolean, path: string, dist: string, detail: string }} ExtensionPreview */

/** Facts not read yet: assess stops at the guard before it needs any of them. @type {Facts} */
const UNREAD = {
  repo: '',
  platforms: [],
  stage: '',
  gate1: null,
  gate2: null,
  guard: { ok: false, detail: '' },
  releasePr: null,
  developSha: '',
  ahead: 0,
  mainAhead: 0,
  openTasks: [],
  found: [],
  previousTag: '',
  previousAt: null,
  changedSinceTag: [],
  devtools: false,
  skills: { ok: false, detail: '' },
  ci: undefined,
  preview: undefined,
};

/** @param {GhIssue} issue @param {string} label */
const has = (issue, label) => issue.labels.some((l) => l.name === label);

/** Conclusions that stop Railway deploying a commit. */
const FAILED = new Set(['failure', 'timed_out', 'startup_failure', 'cancelled', 'action_required']);

/**
 * What on develop HEAD stops staging running it. Railway deploys a develop commit only once every
 * GitHub check on it passes (checkSuites in .railway/railway.ts) and skips it for good otherwise:
 * re-running the check doesn't bring the deploy back (T36). Only each workflow's newest run
 * counts, and staging-sentry's never do: it runs after the deploy. Pure.
 * @param {CommitRun[]} runs
 */
export function deployBlockers(runs) {
  /** @type {Map<string, CommitRun>} */
  const newest = new Map();
  for (const run of runs) {
    if (run.workflowName === SENTRY_WORKFLOW) continue;
    const seen = newest.get(run.workflowName);
    if (!seen || run.databaseId > seen.databaseId) newest.set(run.workflowName, run);
  }
  const done = [...newest.values()].filter((run) => run.status === 'completed');
  return {
    failed: done.filter((run) => FAILED.has(run.conclusion)),
    rerun: done.filter((run) => run.conclusion === 'success' && run.attempt > 1),
  };
}

const REDEPLOY =
  "redeploy develop's latest commit in Railway (the staging environment's app service, Deploy latest commit)";

/**
 * Why staging isn't running develop HEAD, and the one thing that fixes it.
 * @param {Facts} facts
 */
function stagingProblem(facts) {
  const sha = facts.developSha.slice(0, 7);
  const { failed, rerun } = deployBlockers(facts.developRuns ?? []);
  const [first] = failed;
  if (first) {
    const names = failed.map((run) => `${run.workflowName} (${run.url})`).join(', ');
    return {
      detail: `staging can't run ${sha}: Railway deploys develop only once every check on it passes, and ${names} ${failed.length > 1 ? 'have' : 'has'} ${first.conclusion === 'cancelled' ? 'stopped' : 'failed'}`,
      fix: `Get ${first.workflowName} passing on develop. If it failed for want of a secret, set that secret for the staging environment yourself (gh secret set <NAME> --env staging --repo ${facts.repo}), or make the workflow skip with a warning while it's missing. Re-running the check doesn't make Railway deploy: once it passes, ${REDEPLOY}, then run /factory:verify again.`,
    };
  }
  const { problem, detail, url } = facts.preview ?? {};
  if (problem === 'network') {
    return {
      detail: detail ?? '',
      fix: `In this cloud environment's settings, under Network access, allow ${new URL(url ?? '').host}, then run /factory:verify again.`,
    };
  }
  const wrongAddress = {
    detail: `staging isn't at the address this session has (${detail})`,
    fix: "Set STAGING_URL to this product's staging address (Railway shows it on the staging app service) in the settings of the cloud environment you use for this product, then run /factory:verify in a new session.",
  };
  if (problem === 'wrong-address' && facts.cloud) return wrongAddress;
  const [again] = rerun;
  if (again) {
    return {
      detail: `staging still isn't running ${sha}: ${again.workflowName} failed on it before passing on a re-run, and Railway doesn't deploy a commit again after its checks are re-run (staging: ${detail})`,
      fix: `In Railway, ${REDEPLOY}, then run /factory:verify again.${problem === 'address' && facts.cloud ? ' If staging already runs it, STAGING_URL is wrong for this product.' : ''}`,
    };
  }
  if (problem === 'address' && facts.cloud) return wrongAddress;
  return {
    detail: facts.preview?.detail ?? 'staging not read',
    fix: "Staging isn't running develop HEAD: look at the staging deploy logs in Railway, fix the deploy, then run /factory:verify again.",
  };
}

/**
 * The one thing that gets a mobile product's preview ready.
 * @param {MobilePreview | null | undefined} app
 */
function previewFix(app) {
  const again = 'run /factory:verify again';
  const missing = /\b404\b/.test(app?.detail ?? '');
  if (!app || (app.unread && !missing)) return `Once GitHub can be read, ${again}.`;
  if (app.detail.includes(PRODUCT_FILE))
    return `Correct ${PRODUCT_FILE} in a PR into develop that you merge yourself. Then ${again}.`;
  if (app.cause === 'machine')
    return `Nothing is wrong with the app. In an hour or so, ${again}: it has GitHub try once more by itself.`;
  if (app.cause === 'moved') return `To look at the new commit, ${again}.`;
  if (app.url && app.detail.startsWith('gave up after'))
    return `The run (${app.url}) is still going, often in the queue for a Mac. Once it finishes, ${again}.`;
  if (!app.url)
    return `Check that .github/workflows/mobile-preview.yml is on develop, and merge a PR into develop, which starts it. Then ${again}.`;
  return `Look at the run (${app.url}). If the app is at fault, fix it in a PR into develop, which starts a new run. If GitHub's machine was, re-run the failed jobs there. Then ${again}.`;
}

/**
 * What preview-extension.mjs said about a commit. Whatever isn't clearly ready isn't.
 * @param {{ status: number | null, stdout?: string, stderr?: string }} out @param {string} sha
 * @returns {ExtensionPreview}
 */
export function readFolder(out, sha) {
  const none = { ready: false, path: '', dist: '' };
  let said;
  try {
    said = JSON.parse(out.stdout ?? '');
  } catch {
    const why = (out.stderr ?? '').trim().split('\n')[0] || `exit ${out.status}`;
    return { ...none, detail: `it couldn't be checked (${why})` };
  }
  const { ready, path, dist, detail } = said ?? {};
  if (ready !== true)
    return { ...none, detail: String(detail || "it isn't ready, and doesn't say why") };
  if (out.status !== 0 || said.sha !== sha || !path || !dist)
    return { ...none, detail: "it couldn't be checked (its answer isn't about this commit)" };
  return { ready, path: String(path), dist: String(dist), detail: String(detail) };
}

/** What is left of `seconds` after a wait: ci's comes out of the mobile preview's. @param {number} seconds @param {number} waitedMs */
export const timeLeft = (seconds, waitedMs) => Math.max(seconds - Math.round(waitedMs / 1000), 0);

/**
 * What Verify does next. Pure. With `ci` or `preview` undefined it stops at 'read-deploy', and
 * with `sentry` undefined at 'read-sentry', which mean: read them (that waits), then assess again.
 * @param {Facts} facts
 * @param {{ plugin: string }} options
 */
export function assess(facts, { plugin }) {
  const repo = facts.repo;
  /** @type {Check[]} */
  const checks = [];
  /** @param {string} id @param {boolean} ok @param {string} detail @param {string} fix */
  const check = (id, ok, detail, fix) => {
    checks.push({ id, ok, detail, fix: ok ? '' : fix });
    return ok;
  };
  const blockedIssues = facts.openTasks
    .filter((i) => has(i, 'factory:blocked'))
    .map((i) => ({ number: i.number, title: i.title }));
  const buildIssues = facts.openTasks
    .filter((i) => has(i, 'factory:ready') || has(i, 'factory:in-progress'))
    .filter((i) => !has(i, 'factory:blocked'))
    .map((i) => ({ number: i.number, title: i.title }));
  const base = {
    checks,
    args: null,
    releasePr: facts.releasePr?.number ?? null,
    buildIssues,
    blockedIssues,
  };
  /** @param {string} next @param {string} detail */
  const decided = (next, detail) => ({ ok: next !== 'blocked', next, detail, ...base });
  const failed = () => {
    const first = checks.find((c) => !c.ok);
    return decided('blocked', first ? `${first.detail}: ${first.fix}` : 'a check failed');
  };

  const guarded = check(
    'guard',
    facts.guard.ok,
    facts.guard.detail,
    'Open a new Claude Code session in the product folder and run /factory:verify there: the guard only loads in a session started inside the product repo.',
  );
  if (!guarded) return failed();
  // A release that failed is over once there is a fix for it to build or to verify.
  const fixing = facts.releaseRun === 'failed' && (buildIssues.length > 0 || facts.pending);
  if (facts.gate2?.merged && facts.stage === 'gate2' && !fixing) {
    return {
      ...decided('watch', `release PR #${facts.gate2.pr} merged; its release isn't recorded yet`),
      releasePr: facts.gate2.pr,
    };
  }
  if (facts.releasePr) {
    const dossierSha = DOSSIER_SHA.exec(facts.releasePr.body)?.[1] ?? '';
    if (dossierSha && (facts.developSha.startsWith(dossierSha) || facts.onlyBumped)) {
      return decided(
        'gate2',
        `release PR #${facts.releasePr.number} is open and describes develop HEAD`,
      );
    }
  }
  const ready = [
    check(
      'gate1',
      facts.gate1?.state === 'passed',
      `gate 1 is ${facts.gate1?.state ?? 'not started'}`,
      'Merge the spec PR (gate 1) first; /factory:start --wait picks it up.',
    ),
    check(
      'blocked-issues',
      blockedIssues.length === 0,
      blockedIssues.length
        ? `blocked: ${blockedIssues.map((i) => `#${i.number}`).join(', ')}`
        : 'no blocked issues',
      'Each blocked issue has a comment saying what to do; once it is done, run /factory:build.',
    ),
  ].every(Boolean);
  if (!ready) return failed();
  if (buildIssues.length) {
    return decided(
      'build',
      `${buildIssues.length} issue(s) still to build: ${buildIssues.map((i) => `#${i.number}`).join(', ')}`,
    );
  }
  if (facts.ahead === 0)
    return decided('nothing', 'develop has nothing main lacks, so there is nothing to release');

  const synced = check(
    'develop-has-main',
    facts.mainAhead === 0,
    facts.mainAhead === 0
      ? 'develop contains main'
      : `main has ${facts.mainAhead} commit(s) develop lacks`,
    syncDevelopFix(repo, facts.syncDevelop),
  );
  const skills = check(
    'skills',
    facts.skills.ok,
    facts.skills.detail,
    'Run /factory:doctor and install what it lists.',
  );
  if (!synced || !skills) return failed();
  const design = facts.design ?? null;
  const unread = design && 'problem' in design ? design.problem : '';
  if (
    design &&
    !check(
      'design',
      !unread,
      unread
        ? `the drawn screens on develop can't be read: ${unread}`
        : 'the drawn screens are read',
      `Put spec/design/ right in a PR into develop that you merge yourself, since Build may not change it. node "${plugin}/scripts/check-design.mjs" lists all that is wrong. Then run /factory:verify again.`,
    )
  )
    return failed();
  if (facts.ci === undefined || facts.preview === undefined) {
    return { ...decided('read-deploy', 'read ci and staging'), ok: true };
  }
  const ci = facts.ci;
  const green = check(
    'develop-ci',
    ci?.status === 'completed' && ci.conclusion === 'success',
    ci
      ? `ci on develop ${facts.developSha.slice(0, 7)}: ${ci.status === 'completed' ? ci.conclusion : `still ${ci.status}`} (${ci.url})`
      : `ci never ran on develop ${facts.developSha.slice(0, 7)}`,
    ci?.status === 'completed'
      ? 'Fix develop until ci is green (a fix PR into develop), then run /factory:verify again.'
      : ci
        ? 'Run /factory:verify again once ci on develop finishes.'
        : `Merge a PR into develop, which starts ci, then run /factory:verify again. GitHub starts no ci for a commit its bot pushed; a sync-develop workflow from before factory 0.10.1 does that, so delete it.`,
  );
  if (!green) return failed();
  const web = facts.platforms.includes('web');
  const mobile = facts.platforms.includes('mobile');
  const extension = facts.platforms.includes('extension');
  const folder = facts.folder;
  if (
    extension &&
    !check(
      'preview',
      folder?.ready === true,
      folder?.ready
        ? `the extension built from ${facts.developSha.slice(0, 7)} is ready: ${folder.detail}`
        : `the extension built from ${facts.developSha.slice(0, 7)} isn't ready: ${folder?.detail ?? 'not read'}`,
      'If that says what to run or to move, do that. If the extension is at fault, fix it in a PR into develop. Then run /factory:verify again.',
    )
  )
    return failed();
  const preview = facts.preview;
  const app = facts.app;
  // A flow that failed is what Verify is for: its checks file it, and Build fixes it.
  const failing = !app?.ready && app?.cause === 'flows' && app.flows.length > 0;
  if (
    mobile &&
    !check(
      'preview',
      Boolean(app?.ready) || failing,
      app?.ready || failing
        ? `the app ran as ${facts.developSha.slice(0, 7)}: ${app?.detail}`
        : `the mobile preview of ${facts.developSha.slice(0, 7)} isn't ready: ${app?.detail ?? 'not read'}`,
      previewFix(app),
    )
  )
    return failed();
  const problem = stagingProblem(facts);
  const staged =
    mobile || extension
      ? true
      : check(
          'staging',
          !web || Boolean(preview?.ready),
          !web
            ? 'no web platform'
            : preview?.ready
              ? `staging runs ${facts.developSha.slice(0, 7)}`
              : problem.detail,
          problem.fix,
        );
  if (!staged) return failed();
  if (web || mobile) {
    if (facts.sentry === undefined) return decided('read-sentry', 'read Sentry');
    const { ok, detail, fix } = facts.sentry;
    if (!check('sentry', ok, detail, fix)) return failed();
  }

  const dropped = facts.drops?.dropped ?? [];
  const migrations = facts.changedSinceTag.filter((file) => MIGRATIONS.test(file));
  return {
    ...decided('verify', 'every precondition holds'),
    args: {
      repo,
      plugin,
      ...(mobile
        ? { platform: 'mobile', preview: { url: app?.url ?? '', flows: app?.flows ?? [] } }
        : extension
          ? { platform: 'extension', preview: { path: folder?.path, dist: folder?.dist } }
          : { stagingUrl: preview?.url ?? '' }),
      sha: facts.developSha,
      // Left out without a design, so that such a product's checks stay as they were.
      ...(design &&
        !('problem' in design) && {
          design,
          controls: facts.controls?.filter((c) => !dropped.some((d) => d.control === c.control)),
          ...(dropped.length && { dropped }),
        }),
      previousTag: facts.previousTag,
      migrations,
      devtools: facts.devtools,
      loop: currentLoop(facts.found, [facts.gate1?.at ?? null, facts.previousAt]),
      ciUrl: ci?.url ?? '',
      warnings: [
        facts.sentry?.warning ?? '',
        extension ? untried(ci?.url ?? '') : '',
        ...(facts.drops?.warnings ?? []),
      ].filter(Boolean),
    },
  };
}

/** The drawn screens at a commit of develop, and their controls. @param {string} sha @returns {Pick<Facts, 'design' | 'controls'>} */
function readDesignOn(sha) {
  try {
    const design = developDesign(sha);
    return design ? { design, controls: developControls(sha) ?? undefined } : { design };
  } catch (err) {
    return { design: { problem: /** @type {Error} */ (err).message } };
  }
}

/** @param {string[]} args */
function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim()}`);
  return result.stdout;
}

/**
 * Waits for the newest ci run on develop's HEAD to finish.
 * @param {string} repo
 * @param {string} sha
 * @param {number} timeoutMs
 * @param {number} intervalMs
 * @returns {GhRun | null}
 */
function waitForCi(repo, sha, timeoutMs, intervalMs) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    /** @type {GhRun[]} */
    const runs = ghJson([
      'run',
      'list',
      '--repo',
      repo,
      '--branch',
      'develop',
      '--workflow',
      'ci.yml',
      '--limit',
      '10',
      '--json',
      'databaseId,headSha,status,conclusion,url',
    ]);
    const run = runs.find((r) => r.headSha === sha) ?? null;
    if ((run && run.status === 'completed') || Date.now() >= until) return run;
    sleepSync(intervalMs);
  }
}

/**
 * Asks preview-mobile.mjs about develop HEAD's preview run, waiting for it.
 * @param {string} repo @param {string} sha @param {number} seconds @param {number} interval
 * @returns {MobilePreview}
 */
function mobilePreview(repo, sha, seconds, interval) {
  const command = [join(BIN, 'preview-mobile.mjs'), '--sha', sha, '--repo', repo];
  const waits = ['--timeout', String(seconds), '--interval', String(Math.max(interval, 1))];
  const out = spawnSync(process.execPath, [...command, ...waits], { encoding: 'utf8' });
  try {
    return JSON.parse(out.stdout);
  } catch {
    // Its last line says why; the ones before it, what it waited for.
    const why = (out.stderr || '').trim().split('\n').at(-1) || `exit ${out.status}`;
    const detail = `it couldn't be checked (${why})`;
    return { url: '', ready: false, detail, flows: [], unread: true };
  }
}

/** Builds the commit in a folder of its own and starts it in Chromium. It has time limits of its own. @param {string} sha */
function extensionPreview(sha) {
  const out = spawnSync(process.execPath, [join(BIN, 'preview-extension.mjs'), '--sha', sha], {
    encoding: 'utf8',
  });
  return readFolder(out, sha);
}

/**
 * The newest published version, or null before the first. A release without a readable date is an
 * error: fix loops count from it, and guessing would give this release too many or none.
 * @param {{ tagName: string, isDraft: boolean, publishedAt: string | null }[]} releases
 */
export function latestRelease(releases) {
  if (!Array.isArray(releases)) {
    throw new GitHubUnavailableError("GitHub's list of releases can't be read");
  }
  const published = releases
    .filter((r) => !r.isDraft && /^v\d+\.\d+\.\d+$/.test(r.tagName))
    .map((r) => ({ tag: r.tagName, at: r.publishedAt ?? '' }));
  const undated = published.find((r) => Number.isNaN(Date.parse(r.at)));
  if (undated) {
    throw new GitHubUnavailableError(`GitHub gives no publish date for release ${undated.tag}`);
  }
  return published.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null;
}

/**
 * Whether the repo has this commit. GitHub says, as a cloud session's checkout may lack history.
 * @param {string} repo @param {string} sha
 */
function hasCommit(repo, sha) {
  try {
    ghJson(['api', `repos/${repo}/commits/${sha}`]);
    return true;
  } catch (err) {
    // Any other trouble doesn't say.
    return !/HTTP (?:404|422)/.test(/** @type {Error} */ (err).message);
  }
}

/** @param {string} repo */
const listReleases = (repo) =>
  ghJson([
    'release',
    'list',
    '--repo',
    repo,
    '--limit',
    '20',
    '--json',
    'tagName,isDraft,publishedAt',
  ]);

/**
 * How release.yml's newest run on a merged release PR is doing.
 * @param {string} repo @param {string} [merge] the merge commit
 * @returns {NonNullable<Facts['releaseRun']>}
 */
function releaseRun(repo, merge) {
  /** @type {GhRun[]} */
  const runs = ghJson([
    'run',
    'list',
    '--repo',
    repo,
    '--workflow',
    'release.yml',
    '--limit',
    '10',
    '--json',
    'databaseId,headSha,status,conclusion,url,event',
  ]);
  // A rollback is started by hand, on the same commit.
  const run = runs.find((r) => r.headSha === merge && r.event !== 'workflow_dispatch');
  if (!run) return 'none';
  if (run.status !== 'completed') return 'running';
  return run.conclusion === 'success' ? 'done' : 'failed';
}

/**
 * Whether develop is the commit that the release PR describes, but for the version bump that Verify itself
 * merged after its checks: only the version in package.json, and CHANGELOG.md.
 * @param {string} body @param {string} head
 */
function onlyBumped(body, head) {
  const sha = DOSSIER_SHA.exec(body)?.[1];
  if (!sha || head.startsWith(sha)) return false;
  try {
    git(['merge-base', '--is-ancestor', sha, head]);
    const files = git(['diff', '--name-only', sha, head]).split('\n').filter(Boolean);
    if (files.some((file) => !['package.json', 'CHANGELOG.md'].includes(file))) return false;
    const [before, after] = [sha, head].map((at) => {
      const json = JSON.parse(git(['show', `${at}:package.json`]));
      return JSON.stringify({ ...json, version: '' });
    });
    return before === after;
  } catch {
    // This checkout doesn't have that commit, or no package.json: verify again.
    return false;
  }
}

/** How often this starts over because develop moved on, and until when it does so without a preview's time limit. */
const RESTARTS = 3;
const RESTART_MS = 45 * 60_000;
/** The seconds that a new commit's preview needs at the least. */
const RESTART_LEFT = 20 * 60;

/** Whether develop has moved on since. If that can't be read, what was found stands. @param {string} sha */
function developMoved(sha) {
  try {
    git(['fetch', '--quiet', 'origin', 'develop']);
    return git(['rev-parse', 'origin/develop']).trim() !== sha;
  } catch {
    return false;
  }
}

/**
 * @param {string[]} argv
 * @param {{ began?: number, restarts?: number }} [before] when it first started, and how often it started over
 * @returns {number}
 */
function main(argv, { began = Date.now(), restarts = 0 } = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        'ci-timeout': { type: 'string' },
        'staging-timeout': { type: 'string' },
        'preview-timeout': { type: 'string' },
        interval: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  const number = (/** @type {string | undefined} */ text, /** @type {number} */ fallback) =>
    text === undefined ? fallback : /^\d+$/.test(text) ? Number(text) : NaN;
  const ciTimeout = number(values['ci-timeout'], 30);
  const interval = number(values.interval, 30);
  const stagingTimeout = number(values['staging-timeout'], 900);
  const previewTimeout = number(values['preview-timeout'], 6600);
  if (
    values.help ||
    Number.isNaN(ciTimeout) ||
    Number.isNaN(interval + stagingTimeout + previewTimeout)
  ) {
    process.stderr.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  const ledgerPath = join(resolveFactoryDir(), 'ledger.json');
  if (!existsSync(ledgerPath)) {
    const error =
      'no factory ledger here: run /factory:verify in the product repo (or /factory:resume to rebuild the ledger)';
    process.stdout.write(`${JSON.stringify({ ok: false, next: 'blocked', detail: error })}\n`);
    return 1;
  }
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  const repo = String(ledger.repo);
  const r = ['--repo', repo];
  const plugin = PLUGIN_ROOT.replace(/[\\/]+$/, '');
  const guard = guardProbe(repo);
  if (!guard.ok) {
    const result = assess({ ...UNREAD, repo, guard }, { plugin });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 1;
  }
  try {
    trackAllBranches();
    git(['fetch', '--quiet', '--tags', 'origin', 'main', 'develop']);
    const developSha = git(['rev-parse', 'origin/develop']).trim();
    const mainAhead = Number(git(['rev-list', '--count', 'origin/develop..origin/main']).trim());
    const previous = latestRelease(listReleases(repo));
    const previousTag = previous?.tag ?? '';
    const mcp = existsSync('.mcp.json') ? readFileSync('.mcp.json', 'utf8') : '';
    const [releasePr = null] = ghJson([
      'pr',
      'list',
      ...r,
      '--base',
      'main',
      '--head',
      'develop',
      '--state',
      'open',
      '--json',
      'number,url,body',
    ]);
    const releasing = ledger.gates?.gate2?.pr;
    const view = releasing
      ? ghJson(['pr', 'view', String(releasing), ...r, '--json', 'state,mergeCommit'])
      : null;
    const merged = view?.state === 'MERGED';
    const stage = String(ledger.blocked?.resumeStage ?? ledger.stage);
    /** @type {Facts} */
    const facts = {
      repo,
      platforms: ledger.platforms ?? [],
      gate1: ledger.gates?.gate1 ?? null,
      stage,
      gate2: releasing ? { pr: releasing, merged } : null,
      ...(merged &&
        stage === 'gate2' && {
          releaseRun: releaseRun(repo, view.mergeCommit?.oid),
          pending: git(['diff', '--name-only', 'origin/main...origin/develop']).trim() !== '',
        }),
      onlyBumped: releasePr ? onlyBumped(releasePr.body, developSha) : false,
      guard,
      releasePr,
      developSha,
      ahead: Number(git(['rev-list', '--count', 'origin/main..origin/develop']).trim()),
      mainAhead,
      syncDevelop: mainAhead > 0 ? newestSyncRun(repo) : null,
      openTasks: ghJson([
        'issue',
        'list',
        ...r,
        '--label',
        'factory:task',
        '--state',
        'open',
        '--limit',
        '500',
        '--json',
        'number,title,labels',
      ]),
      found: ghJson([
        'issue',
        'list',
        ...r,
        '--label',
        'factory:found-in-verify',
        '--state',
        'all',
        '--limit',
        '200',
        '--json',
        'body,createdAt',
      ]),
      previousTag,
      previousAt: previous?.at ?? null,
      changedSinceTag: git([
        'diff',
        '--name-only',
        `${previousTag || 'origin/main'}...origin/develop`,
      ])
        .split('\n')
        .filter(Boolean),
      devtools: /"chrome-devtools"\s*:/.test(mcp),
      cloud: usesRest(process.env),
      skills: probe(['doctor.mjs', '--json'], 'doctor reported missing skills or tools'),
      ci: undefined,
      preview: undefined,
    };
    let result = assess(facts, { plugin });
    if (result.next === 'read-deploy') {
      Object.assign(facts, readDesignOn(developSha));
      if (facts.controls && facts.design && 'screens' in facts.design)
        facts.drops = readDropped(repo, developSha, facts.controls, facts.design.screens);
      // One that can't be read stops here, before the long wait.
      result = assess(facts, { plugin });
    }
    if (result.next === 'read-deploy') {
      const started = Date.now();
      // An app's whole wait, ci's part included, ends with the preview's.
      const ciMs = facts.platforms.includes('mobile')
        ? Math.min(ciTimeout * 60_000, previewTimeout * 1000)
        : ciTimeout * 60_000;
      facts.ci = waitForCi(repo, developSha, ciMs, interval * 1000);
      facts.preview = null;
      if (facts.ci?.conclusion === 'success' && facts.platforms.includes('mobile')) {
        // It has been running beside ci since the same push.
        const left = timeLeft(previewTimeout, Date.now() - started);
        facts.app = mobilePreview(repo, developSha, left, interval);
      }
      if (facts.ci?.conclusion === 'success' && facts.platforms.includes('extension'))
        facts.folder = extensionPreview(developSha);
      if (facts.ci?.conclusion === 'success' && facts.platforms.includes('web')) {
        /** @returns {CommitRun[]} */
        const runsOnHead = () =>
          ghJson([
            'run',
            'list',
            ...r,
            '--commit',
            developSha,
            '--limit',
            '50',
            '--json',
            'databaseId,workflowName,status,conclusion,attempt,url',
          ]);
        facts.developRuns = runsOnHead();
        // A failed check means Railway skipped this commit: look once instead of waiting 15 minutes.
        const skipped = deployBlockers(facts.developRuns).failed.length > 0;
        const out = spawnSync(
          process.execPath,
          [
            join(BIN, 'preview-web.mjs'),
            '--sha',
            developSha,
            ...r,
            '--interval',
            String(Math.max(interval, 1)),
            ...['--timeout', skipped ? '0' : String(stagingTimeout)],
          ],
          { encoding: 'utf8' },
        );
        try {
          facts.preview = JSON.parse(out.stdout);
        } catch {
          // No staging URL, GitHub unreachable or a bad URL: staging can't be checked, which needs you.
          const none = out.status === 3 ? { problem: /** @type {const} */ ('wrong-address') } : {};
          const why = (out.stderr || '').trim().split('\n')[0] || `exit ${out.status}`;
          const detail = `staging couldn't be checked (${why})`;
          facts.preview = { url: '', ready: false, detail, ...none };
        }
        const { seen, ready } = facts.preview ?? {};
        if (facts.cloud && facts.preview && !ready && seen && !hasCommit(repo, seen)) {
          const detail = `it runs commit ${seen.slice(0, 7)}, which ${repo} doesn't have`;
          facts.preview = { ...facts.preview, detail, problem: 'wrong-address' };
        }
        // A check may have failed, or been re-run, while staging was awaited.
        if (!facts.preview?.ready && !skipped) facts.developRuns = runsOnHead();
      }
      result = assess(facts, { plugin });
      if (result.next === 'blocked' && restarts < RESTARTS) {
        const mobile = facts.platforms.includes('mobile');
        const left = timeLeft(previewTimeout, Date.now() - started);
        const time = mobile ? left >= RESTART_LEFT : Date.now() - began < RESTART_MS;
        if (time && developMoved(developSha)) {
          process.stderr.write('verify-plan: develop has a newer commit: starting over with it\n');
          return main([...argv, ...(mobile ? ['--preview-timeout', String(left)] : [])], {
            began,
            restarts: restarts + 1,
          });
        }
      }
    }
    if (result.next === 'read-sentry') {
      const intervalMs = Math.max(interval, 1) * 1000;
      facts.sentry = facts.platforms.includes('mobile')
        ? checkMobileSentry({ git })
        : checkSentry({ repo, sha: developSha, git, intervalMs });
      result = assess(facts, { plugin });
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.next === 'blocked' ? 1 : 0;
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ ok: false, next: 'blocked', detail: /** @type {Error} */ (err).message })}\n`,
    );
    return err instanceof GitHubUnavailableError ? 4 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

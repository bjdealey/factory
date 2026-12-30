#!/usr/bin/env node
// @ts-check
// /factory:verify step 4 (SPEC-verify, Phase C): merges the version bump PR the release lead
// opened into develop, once its checks pass. It is the one merge Verify makes, and the Verify
// session makes it rather than an agent: in T36 auto mode refused the release lead's own merge.
// It merges only a PR that is exactly a version bump: open, into develop, from
// chore/version-<version>, changing nothing but package.json and CHANGELOG.md, at the head
// commit that was checked. Run it as a background shell command: it waits for the checks.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GitHubUnavailableError, ghJson, ghStatus } from './lib/gh.mjs';
import { MergeRefusedError, mergeIntoDevelop } from './lib/merge.mjs';
import { sleepSync } from './lib/sleep.mjs';

const USAGE = `usage: node merge-bump.mjs --result <verify-result.json> [--timeout <minutes>] [--interval <seconds>]
  Merges the result's version bump PR into develop once its checks pass (waits up to 30 minutes).
Prints JSON: {ready, pr, version, detail}; ready means develop now carries the version.
exit codes: 0 ready, 1 not merged (detail says why), 2 bad usage, 4 GitHub unreachable`;

/** The only files a version bump changes (release-version.mjs --write). */
const BUMP_FILES = new Set(['package.json', 'CHANGELOG.md']);

/**
 * @typedef {object} BumpPr
 * @property {string} state
 * @property {boolean} isDraft
 * @property {string} baseRefName
 * @property {string} headRefName
 * @property {string} headRefOid
 * @property {{ path: string }[]} files
 *
 * @typedef {{ name: string, bucket: string, link: string }} PrCheck
 */

/**
 * Why this open PR isn't a version bump Verify may merge; empty if it is. Pure.
 * @param {BumpPr} pr
 * @param {string} version
 * @returns {string[]}
 */
export function bumpProblems(pr, version) {
  const problems = [];
  if (pr.baseRefName !== 'develop') problems.push(`it targets ${pr.baseRefName}, not develop`);
  const branch = `chore/version-${version}`;
  if (pr.headRefName !== branch) problems.push(`its branch is ${pr.headRefName}, not ${branch}`);
  if (pr.isDraft) problems.push("it's a draft");
  const other = pr.files.map((f) => f.path).filter((path) => !BUMP_FILES.has(path));
  if (other.length) {
    const more = other.length > 3 ? ` and ${other.length - 3} more` : '';
    problems.push(
      `it changes ${other.slice(0, 3).join(', ')}${more}, not only package.json and CHANGELOG.md`,
    );
  } else if (!pr.files.length) problems.push('it changes nothing');
  return problems;
}

/**
 * Where a PR's checks stand, from `gh pr checks --json name,bucket,link`. Pure.
 * @param {PrCheck[]} checks
 * @returns {{ state: 'pass' | 'pending' | 'fail', detail: string }}
 */
export function checksState(checks) {
  const failed = checks.filter((c) => c.bucket === 'fail' || c.bucket === 'cancel');
  if (failed.length) {
    const names = failed.map((c) => `${c.name} (${c.link})`).join(', ');
    return { state: 'fail', detail: `its checks failed: ${names}` };
  }
  const pending = checks.filter((c) => c.bucket === 'pending');
  if (!checks.length) return { state: 'pending', detail: 'no checks have started on it' };
  if (pending.length) {
    return {
      state: 'pending',
      detail: `${pending.map((c) => c.name).join(', ')} still running`,
    };
  }
  return { state: 'pass', detail: `${checks.length} check(s) passed` };
}

/**
 * The PR's checks. gh exits 8 while some are pending and 1 when one failed, printing the JSON
 * either way; with none at all it prints only an error.
 * @param {number} pr @param {string} repo
 * @returns {PrCheck[]}
 */
function readChecks(pr, repo) {
  const out = ghStatus(['pr', 'checks', String(pr), '--repo', repo, '--json', 'name,bucket,link']);
  try {
    const parsed = JSON.parse(out.stdout);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Not JSON: see below.
  }
  if (/no checks reported/i.test(out.stderr)) return [];
  throw new GitHubUnavailableError(
    `\`gh pr checks\` failed: ${out.stderr.trim().split('\n')[0] || `exit ${out.status}`}`,
  );
}

/** @param {number} pr @param {string} repo @returns {BumpPr} */
const readPr = (pr, repo) =>
  ghJson([
    'pr',
    'view',
    String(pr),
    '--repo',
    repo,
    '--json',
    'state,isDraft,baseRefName,headRefName,headRefOid,files',
  ]);

/** develop's version on GitHub, or '' if it can't be read. @param {string} repo */
function developVersion(repo) {
  try {
    const file = ghJson(['api', `repos/${repo}/contents/package.json?ref=develop`]);
    const text = Buffer.from(String(file.content ?? ''), 'base64').toString('utf8');
    return String(JSON.parse(text).version ?? '');
  } catch (err) {
    if (err instanceof GitHubUnavailableError) throw err;
    return '';
  }
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        result: { type: 'string' },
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
  const timeout = Number(values.timeout);
  const interval = Number(values.interval);
  if (values.help || !values.result || !(timeout >= 0) || !(interval > 0)) {
    process.stderr.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }

  let result;
  try {
    result = JSON.parse(readFileSync(values.result, 'utf8'));
  } catch (err) {
    process.stderr.write(
      `merge-bump: can't read ${values.result}: ${/** @type {Error} */ (err).message}\n`,
    );
    return 2;
  }
  const repo = typeof result?.repo === 'string' ? result.repo : '';
  const release = result?.release;
  const version = typeof release?.version === 'string' ? release.version : '';
  const pr = Number.isInteger(release?.pr) ? release.pr : 0;
  /** @param {boolean} ready @param {string} detail */
  const done = (ready, detail) => {
    process.stdout.write(`${JSON.stringify({ ready, pr, version, detail })}\n`);
    return ready ? 0 : 1;
  };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !version) {
    return done(false, 'the Verify result has no repo or release version');
  }

  try {
    if (pr === 0) {
      // The release lead opened no PR because develop already carries the version.
      const onDevelop = developVersion(repo);
      return onDevelop === version
        ? done(true, `develop already carries ${version}`)
        : done(
            false,
            `no version bump PR was opened, and develop carries ${onDevelop || 'no version'}, not ${version}`,
          );
    }
    const view = readPr(pr, repo);
    if (view.state === 'MERGED') {
      return view.baseRefName === 'develop'
        ? done(true, `PR #${pr} is already merged into develop`)
        : done(false, `PR #${pr} was merged into ${view.baseRefName}, not develop`);
    }
    if (view.state !== 'OPEN') return done(false, `PR #${pr} is ${view.state.toLowerCase()}`);
    const problems = bumpProblems(view, version);
    if (problems.length) {
      return done(false, `PR #${pr} isn't only a version bump: ${problems.join('; ')}`);
    }

    const until = Date.now() + timeout * 60_000;
    for (;;) {
      const checks = checksState(readChecks(pr, repo));
      if (checks.state === 'fail') return done(false, `PR #${pr}: ${checks.detail}`);
      if (checks.state === 'pass') break;
      if (Date.now() >= until) {
        return done(false, `PR #${pr}: ${checks.detail} after ${timeout} minutes`);
      }
      sleepSync(interval * 1000);
    }

    // This checks the PR again, for what it changes too: it may have moved while the checks ran.
    let result;
    try {
      result = mergeIntoDevelop({
        repo,
        pr,
        subject: `chore: bump version to ${version} (#${pr})`,
        inspect: (pull) => {
          const now = readPr(pr, repo);
          if (now.headRefOid !== pull.head.sha) return 'it got new commits while being checked';
          const more = bumpProblems(now, version);
          return more.length ? `it isn't only a version bump: ${more.join('; ')}` : '';
        },
      });
    } catch (err) {
      if (!(err instanceof MergeRefusedError)) throw err;
      return done(false, `PR #${pr} didn't merge: ${err.message}`);
    }
    if (!result.merged) return done(false, `PR #${pr} didn't merge: ${result.reason}`);
    return done(true, `merged PR #${pr} into develop`);
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    process.stdout.write(`${JSON.stringify({ ready: false, pr, version, detail: err.message })}\n`);
    return 4;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

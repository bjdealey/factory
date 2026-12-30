#!/usr/bin/env node
// @ts-check
// Verify, Phase C step 1 (SPEC-verify): the next version and its CHANGELOG entry, from the
// conventional-commit subjects merged since the last release tag. While on 0.x a feature or a
// breaking change bumps the minor version and fixes alone bump the patch; from 1.0, breaking
// changes bump the major. A version already ahead of the last tag is kept, so running it twice
// changes nothing, unless a release PR already took that version to main without getting a tag:
// that release failed or rolled back, production and Sentry saw it, so the version is spent and
// the next one counts only what was merged since. The release PR may be merged with a merge commit
// or squashed (git 2.38 or newer). Run it in a checkout of the product repo; the release lead
// commits the result.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `usage: node release-version.mjs [--write] [--since <tag>] [--date <YYYY-MM-DD>] [--dir <checkout>]
  --since  the previous release tag (default: the newest v* tag; none means a first release)
  --write  update package.json and CHANGELOG.md (default: only print what would change)
Prints JSON: {previous, attempted, current, version, bump, changed, entry}
  (attempted: the version of a release that reached main since the last tag but got no tag).
exit codes: 0 done, 1 package.json unreadable or git failed, 2 bad usage`;

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;
const SUBJECT = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/;

/** @typedef {{ subject: string, body: string }} Commit */
/** @typedef {'major' | 'minor' | 'patch' | 'none'} Bump */

/** @param {string} version @returns {[number, number, number]} */
function parse(version) {
  const m = SEMVER.exec(version.replace(/^v/, ''));
  if (!m) throw new Error(`"${version}" isn't a semver version`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** @param {[number, number, number]} a @param {[number, number, number]} b */
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * How big a change these commits are.
 * @param {Commit[]} commits
 * @param {number} major the released major version
 * @returns {Bump}
 */
export function bumpFor(commits, major) {
  if (commits.length === 0) return 'none';
  const kinds = commits.map((c) => {
    const m = SUBJECT.exec(c.subject);
    if (m?.[3] || /^BREAKING[ -]CHANGE:/m.test(c.body)) return 'breaking';
    return m?.[1]?.toLowerCase() ?? 'other';
  });
  if (kinds.includes('breaking')) return major >= 1 ? 'major' : 'minor';
  if (kinds.includes('feat')) return 'minor';
  return 'patch';
}

/**
 * The version to release.
 * @param {string} current package.json's version
 * @param {string} previousTag '' for a first release
 * @param {Commit[]} commits merged since previousTag, or since the attempted release
 * @param {string} [attempted] the version of a release PR merged into main since previousTag
 *   that got no tag: it failed or rolled back, so it is spent and never released again
 * @returns {{ version: string, bump: Bump, changed: boolean }}
 */
export function nextVersion(current, previousTag, commits, attempted = '') {
  const now = parse(current);
  // With no tag yet, nothing has been released: a version above 0.0.0 was bumped already.
  /** @type {[number, number, number]} */
  const tagged = previousTag ? parse(previousTag) : [0, 0, 0];
  const tried = attempted ? parse(attempted) : null;
  const base = tried && compare(tried, tagged) > 0 ? tried : tagged;
  if (compare(now, base) > 0) return { version: current, bump: 'none', changed: false };
  const bump = bumpFor(commits, base[0]);
  if (bump === 'none') return { version: current, bump, changed: false };
  /** @type {[number, number, number]} */
  const next =
    bump === 'major'
      ? [base[0] + 1, 0, 0]
      : bump === 'minor'
        ? [base[0], base[1] + 1, 0]
        : [base[0], base[1], base[2] + 1];
  const version = next.join('.');
  return { version, bump, changed: version !== current };
}

const GROUPS = [
  { heading: 'Added', types: ['feat'] },
  { heading: 'Fixed', types: ['fix'] },
  { heading: 'Changed', types: ['perf', 'refactor', 'revert', 'other'] },
];

/**
 * The CHANGELOG.md entry (Keep a Changelog). Chores, CI, tests, docs and style are left out.
 * @param {string} version
 * @param {string} date YYYY-MM-DD
 * @param {Commit[]} commits
 */
export function changelogEntry(version, date, commits) {
  const lines = [`## [${version}] - ${date}`];
  for (const group of GROUPS) {
    const items = commits.flatMap((c) => {
      const m = SUBJECT.exec(c.subject);
      const type = m ? m[1].toLowerCase() : 'other';
      if (!group.types.includes(type)) return [];
      if (/^chore: release v/.test(c.subject)) return [];
      return [`- ${m ? m[4] : c.subject}`];
    });
    // Markdown formatters (the product's Prettier) want a blank line under every heading.
    if (items.length) lines.push('', `### ${group.heading}`, '', ...items);
  }
  if (lines.length === 1) lines.push('', '- Maintenance only.');
  return `${lines.join('\n')}\n`;
}

const HEADER = `# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).
`;

/**
 * CHANGELOG.md with the entry added above the previous one; unchanged if it's already there.
 * @param {string | null} text the current file, or null if there is none
 * @param {string} version
 * @param {string} entry
 */
export function updateChangelog(text, version, entry) {
  const current = (text ?? HEADER).replace(/\r\n/g, '\n');
  if (current.includes(`## [${version}]`)) return current;
  const at = current.search(/^## \[/m);
  if (at < 0) return `${current.trimEnd()}\n\n${entry}`;
  return `${current.slice(0, at)}${entry}\n${current.slice(at)}`;
}

/**
 * package.json with a new version, formatting kept.
 * @param {string} text
 * @param {string} version
 */
export function setPackageVersion(text, version) {
  const next = text.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`);
  if (next === text && !text.includes(`"version": "${version}"`)) {
    throw new Error('package.json has no "version" field to update');
  }
  return next;
}

/** @param {string[]} args @param {string} cwd */
function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim()}`);
  return result.stdout;
}

/** @param {string} cwd */
function latestTag(cwd) {
  const result = spawnSync(
    'git',
    ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*.[0-9]*.[0-9]*'],
    {
      cwd,
      encoding: 'utf8',
    },
  );
  return result.status === 0 ? result.stdout.trim() : '';
}

const PR_MERGE = /^Merge pull request #(\d+) from (\S+)$/;
const BRANCH_MERGE = /^Merge (?:remote-tracking )?branch '[^']+'(?: of \S+)? into \S+$/;

// A squash-merged release PR keeps only its title (dossier.mjs writes it).
const SQUASHED_RELEASE = /^Release v\d+\.\d+\.\d+(?: \(#\d+\))?$/;

/** A release PR: develop into main, merged with a merge commit or squashed. @param {string} subject */
const isRelease = (subject) =>
  SQUASHED_RELEASE.test(subject) || /\/develop$/.test(PR_MERGE.exec(subject)?.[2] ?? '');

/**
 * Commits as the changelog should see them. Build squash-merges, so each commit on develop is
 * already one PR with its title as the subject. A PR merged with a merge commit instead is read
 * by its title (the first line of the merge commit's body). A branch merge, such as
 * the one that brings a release back from main, changes nothing that ships, and a release PR
 * ships what develop's own commits already list, so both are left out.
 * @param {Commit[]} commits
 * @returns {Commit[]}
 */
export function fromMerges(commits) {
  return commits.flatMap((c) => {
    if (BRANCH_MERGE.test(c.subject) || isRelease(c.subject)) return [];
    const pr = PR_MERGE.exec(c.subject);
    if (!pr) return [c];
    const [title = '', ...rest] = c.body.trim().split('\n');
    if (!title.trim()) return [c];
    const subject = title.includes(`#${pr[1]}`) ? title.trim() : `${title.trim()} (#${pr[1]})`;
    return [{ subject, body: rest.join('\n') }];
  });
}

/**
 * The newest release PR merged into main since previousTag. It has no tag (that would be
 * previousTag), so it failed or rolled back. A squash-merged one is known only by its title,
 * `Release vX.Y.Z (#n)`: retitled when it was merged, it isn't recognised.
 * @param {string} previousTag @param {string} cwd
 * @returns {{ sha: string, version: string } | null}
 */
function attemptedRelease(previousTag, cwd) {
  const range = previousTag ? [`${previousTag}..HEAD`] : ['HEAD'];
  for (const line of git(['log', '--format=%H%x1f%s', ...range], cwd).split('\n')) {
    const [sha = '', subject = ''] = line.split('\x1f');
    if (!sha || !isRelease(subject.trim())) continue;
    const version = JSON.parse(git(['show', `${sha}:package.json`], cwd)).version;
    return { sha, version: typeof version === 'string' ? version : '0.0.0' };
  }
  return null;
}

/**
 * Why this git is too old for `merge-tree --write-tree`; '' when it isn't, or can't be told.
 * @param {string} output what `git --version` printed
 */
export function oldGitError(output) {
  const [, found = '', major, minor] = /git version ((\d+)\.(\d+)(?:\.\d+)?)/.exec(output) ?? [];
  const old = found !== '' && (Number(major) - 2 || Number(minor) - 38) < 0;
  return old ? `git 2.38 or newer is needed (found ${found})` : '';
}

/**
 * The tree that merging ref into base gives, '' if they conflict.
 * @param {string} base @param {string} ref @param {string} cwd
 */
function mergedTree(base, ref, cwd) {
  const args = ['merge-tree', '--write-tree', base, ref];
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status === 1) return '';
  if (result.status !== 0) {
    const failed = `git ${args.join(' ')}: ${result.stderr.trim()}`;
    throw new Error(oldGitError(git(['--version'], cwd)) || failed);
  }
  return result.stdout.trim();
}

/**
 * The develop commit that a squashed release was cut from. A squash commit shares no history with
 * develop, so `since..HEAD` can't tell what it shipped, but its content can: merging that develop
 * commit into main as it was gives the squash commit's tree, also when main had a hotfix develop
 * didn't. It was cut before the squash commit existed, so a commit containing that one (the sync
 * merge and all after it) is never it. Commits that net to nothing give the same tree, so the
 * oldest match is taken: one that didn't ship mustn't be lost, even if one that did is then listed
 * again. A commit on main that isn't a release (a hotfix) or changes no file shipped nothing of
 * develop's, so the one before it is tried. With no match at all, `since..HEAD` stands.
 * Known limits, which list shipped commits again: a squash-merged release that was retitled is
 * stepped over, and so is a hotfix that was also committed on develop. One that leaves commits out:
 * if main had a commit develop hadn't merged at the cut, a revert and reapply of the whole release
 * made before the sync aren't listed (together they change nothing).
 * @param {string} since a tag or commit @param {string} cwd
 * @returns {string} '' when `since..HEAD` is already right
 */
function squashedFrom(since, cwd) {
  const develop = git(['rev-list', '--first-parent', 'HEAD'], cwd).trim().split('\n');
  const onDevelop = new Set(develop);
  /** @param {string} ref */
  const resolve = (ref) => git(['rev-parse', ref], cwd).trim();
  /** @param {string} ref @returns {Set<string>} the commits up to HEAD that contain ref */
  const containing = (ref) =>
    new Set(git(['rev-list', '--ancestry-path', `${ref}..HEAD`], cwd).split('\n'));
  let commit = resolve(`${since}^{commit}`);
  while (!onDevelop.has(commit)) {
    const line = git(['log', '-n', '1', '--format=%P%x1f%s', commit], cwd).trim();
    const [parents = '', subject = ''] = line.split('\x1f');
    const [before = '', merged = ''] = parents.split(' ');
    // A merge commit of develop: `since..HEAD` already leaves out what it brought.
    if (!before || onDevelop.has(merged)) break;
    const released = resolve(`${commit}^{tree}`);
    const unchanged = resolve(`${before}^{tree}`);
    if (isRelease(subject) && released !== unchanged) {
      const shipped = containing(commit);
      const synced = containing(before);
      let oldest = '';
      for (const candidate of develop) {
        if (shipped.has(candidate)) continue;
        const tree = mergedTree(before, candidate, cwd);
        if (tree === released) oldest = candidate;
        // Older than the sync of `before`, one that adds nothing to it ends the search. A newer
        // one may only be reverting what is reapplied further back.
        else if (tree === unchanged && !synced.has(candidate)) break;
      }
      if (oldest) return oldest;
    }
    commit = before;
  }
  return '';
}

/**
 * What merged into develop since a release or an attempted one.
 * @param {string} since a tag or commit, '' for all of history @param {string} cwd
 * @returns {Commit[]}
 */
function commitsSince(since, cwd) {
  const released = since ? [since, squashedFrom(since, cwd)].filter(Boolean) : [];
  const range = ['HEAD', ...(released.length ? ['--not', ...released] : [])];
  const out = git(['log', '--first-parent', '--format=%s%x1f%b%x1e', ...range], cwd);
  return fromMerges(
    out
      .split('\x1e')
      .map((record) => record.trim())
      .filter(Boolean)
      .map((record) => {
        const [subject = '', body = ''] = record.split('\x1f');
        return { subject: subject.trim(), body };
      }),
  );
}

/** @param {string[]} argv */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        write: { type: 'boolean', default: false },
        since: { type: 'string' },
        date: { type: 'string' },
        dir: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const date = values.date ?? (process.env.FACTORY_NOW ?? new Date().toISOString()).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    process.stderr.write(`--date must be YYYY-MM-DD\n${USAGE}\n`);
    return 2;
  }
  const cwd = values.dir ?? process.cwd();
  try {
    const pkgPath = join(cwd, 'package.json');
    const pkgText = readFileSync(pkgPath, 'utf8');
    const current = JSON.parse(pkgText).version;
    const previous = values.since ?? latestTag(cwd);
    const attempt = attemptedRelease(previous, cwd);
    const commits = commitsSince(attempt?.sha ?? previous, cwd);
    const next = nextVersion(current, previous, commits, attempt?.version);
    const entry = changelogEntry(next.version, date, commits);
    if (values.write && next.changed) {
      writeFileSync(pkgPath, setPackageVersion(pkgText, next.version));
      const logPath = join(cwd, 'CHANGELOG.md');
      const log = existsSync(logPath) ? readFileSync(logPath, 'utf8') : null;
      writeFileSync(logPath, updateChangelog(log, next.version, entry));
    }
    const out = { previous, attempted: attempt?.version ?? '', current, ...next, entry };
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`release-version: ${/** @type {Error} */ (err).message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

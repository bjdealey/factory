#!/usr/bin/env node
// @ts-check
// Verify, Phase C steps 2–3 (SPEC-verify): renders the release dossier from the verify
// workflow's result, GitHub and the ledger, checks its format, and with --publish opens (or
// updates) the release PR from develop to main, labelled factory:release, and records Gate 2 as
// pending. It refuses a result with a blocking finding: the release PR never opens with one.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { releasedAccess, sameKey } from './extension-access.mjs';
import { ESTIMATES } from './budget.mjs';
import { ApprovalError, readApproval } from './lib/cycle.mjs';
import {
  budgetFromRuns,
  checkDossier,
  dossierVersion,
  renderDossier,
  sectionItems,
} from './lib/dossier.mjs';
import { GitHubUnavailableError, ghJson, ghRun } from './lib/gh.mjs';
import { ledger } from './lib/ledger-cli.mjs';
import { trackAllBranches } from './lib/origin.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';
import { PRODUCT_FILE, ProductError, addedAccess, parseProduct } from './lib/product.mjs';
import { SHIPPED_TAG } from './lib/rebuild.mjs';

const USAGE = `usage: node dossier.mjs --result <verify-result.json> [--repo <owner/name>] [--out <file>]
                        [--files <file>] [--publish]
       node dossier.mjs --check <dossier.md>
  --result   what workflows/verify.js returned
  --out      write the dossier here (default: print it in the JSON)
  --files    the files the release changes, one per line
             (default: git diff --name-only origin/main...origin/develop)
  --publish  open or update the release PR and record gate2 pending
  --check    only check a dossier's format
Prints JSON: {ok, version, problems, out, pr, url, created, warnings}.
exit codes: 0 done, 1 refused (blocking findings, format problems, unreadable input),
            2 bad usage, 4 GitHub unreachable`;

/** @param {unknown} value */
const print = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

/** @param {string[]} args */
function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim()}`);
  return result.stdout;
}

/** @param {any} issue */
const riskOf = (issue) =>
  (issue.labels ?? [])
    .map((/** @type {{ name: string }} */ l) => l.name)
    .find((/** @type {string} */ n) => n.startsWith('risk:'))
    ?.slice(5) ?? 'high';

/**
 * What a feature's release ships, when its spec PR approved a list of issues: those issues, and
 * all since the last release before that approval, which a hotfix released since doesn't change.
 * Once the feature is out, what comes after is a release like any other: all since the release PR
 * that last went out was merged, as a hotfix after it ships nothing else from `develop`.
 * @param {string} repo
 * @param {{ number: number, mergedAt: string | null }} spec
 * @returns {{ since: string, issues: Set<number>, problem?: string } | null}
 */
function readFeature(repo, spec) {
  const approvedAt = spec.mergedAt;
  if (!approvedAt) return null;
  /** @type {{ tagName: string, publishedAt: string | null, isDraft: boolean }[]} */
  const releases = ghJson([
    'release',
    'list',
    '--repo',
    repo,
    '--limit',
    '100',
    '--json',
    'tagName,publishedAt,isDraft',
  ]);
  const published = releases
    .flatMap((r) =>
      r.isDraft || !r.publishedAt || !SHIPPED_TAG.test(r.tagName) ? [] : [r.publishedAt],
    )
    .sort();
  /** @type {{ createdAt: string, mergedAt: string | null }[]} */
  const releasePrs = ghJson([
    'pr',
    'list',
    '--repo',
    repo,
    '--base',
    'main',
    '--label',
    'factory:release',
    '--state',
    'merged',
    '--limit',
    '100',
    '--json',
    'createdAt,mergedAt',
  ]);
  const out = releasePrs
    .flatMap((pr) => (pr.mergedAt && pr.createdAt >= approvedAt ? [pr.mergedAt] : []))
    .filter((merged) => published.some((at) => at >= merged))
    .sort()
    .pop();
  if (out) return { since: out, issues: new Set() };
  const since = published.filter((at) => at < approvedAt).pop();
  // A first release ships everything, and has nothing to tell apart.
  if (!since) return null;
  try {
    const approval = readApproval(spec.number, repo);
    return approval && { since, issues: new Set(approval.issues) };
  } catch (err) {
    if (!(err instanceof ApprovalError)) throw err;
    return { since, issues: new Set(), problem: err.message };
  }
}

/**
 * What the dossier says about an app, from the settings on develop, which is what ships.
 * @param {any} result
 * @returns {import('./lib/dossier.mjs').MobileRelease}
 */
function readMobile(result) {
  const { mobile, existing } = parseProduct(git(['show', `origin/develop:${PRODUCT_FILE}`]));
  if (!mobile) throw new ProductError(`${PRODUCT_FILE} on develop has no mobile settings`);
  const { stores, expoProject, ascApp } = mobile;
  const previewUrl = result.preview?.url ?? '';
  return { stores, expoProject, ascApp, previewUrl, ...(existing && { existing }) };
}

/**
 * What the dossier says about an extension, from the settings on develop and the previous release's. It throws when either
 * can't be read: a list that misses something new would be worse than no release PR.
 * @param {string} previousTag
 * @returns {import('./lib/dossier.mjs').ExtensionRelease}
 */
function readExtension(previousTag) {
  const { name, extension } = parseProduct(git(['show', `origin/develop:${PRODUCT_FILE}`]));
  if (!extension)
    throw new ProductError(`${PRODUCT_FILE} on develop has no settings of an extension`);
  // The release ships the two together, so what main has and develop doesn't would be missing from the list.
  const main = ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'];
  if (
    spawnSync('git', main).status === 0 &&
    spawnSync('git', ['merge-base', '--is-ancestor', 'origin/main', 'origin/develop']).status !== 0
  )
    throw new ProductError(
      "main has commits that develop doesn't, so the new access can't be listed. Run /factory:verify again: it starts with bringing them together",
    );
  if (!previousTag) return { name, added: addedAccess(null, extension) };
  const released = releasedAccess(process.cwd(), previousTag);
  sameKey(extension, released);
  return { name, added: addedAccess(released.access, extension) };
}

/**
 * The text without the folders of this machine, since the PR is public: a path in the preview or in this checkout becomes
 * the file's path in the repo, and the home folder, which has the user's name in it, becomes ~.
 * @param {string} text
 * @param {any} preview  what preview-extension.mjs printed: only `dist` is a full path there
 */
function withoutFolders(text, preview) {
  const root = process.cwd();
  const { path, dist } = preview ?? {};
  const folders = [
    typeof dist === 'string' ? dist.replace(/[\\/]+apps[\\/]extension[\\/]dist[\\/]*$/, '') : '',
    typeof path === 'string' && path ? resolve(root, path) : '',
    root,
    git(['rev-parse', '--show-toplevel']).trim(),
  ];
  const clean = (
    /** @type {string} */ out,
    /** @type {string} */ folder,
    /** @type {string} */ name,
    within = '',
  ) => {
    const parts = folder.split(/[\\/]+/).filter(Boolean);
    // Not the root of a disk.
    if (parts.length < 2) return out;
    const drive = /^([A-Za-z]):$/.exec(parts[0])?.[1];
    const words = (drive ? parts.slice(1) : parts).map((p) =>
      p.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'),
    );
    // C:\a, C:/a, c:\\a in JSON, and Git Bash's /c/a.
    const start = drive ? `(?:${drive}:|/${drive}(?=/))[\\\\/]+` : '/';
    const all = `${start}${words.join('[\\\\/]+')}`;
    const flags = drive ? 'gi' : 'g';
    return out
      .replace(new RegExp(`${all}[\\\\/]+(?=[\\w.@~-])`, flags), within)
      .replace(new RegExp(`${all}(?![\\w-])`, flags), name);
  };
  const inside = folders.reduce((out, folder) => clean(out, folder, "the product's folder"), text);
  return clean(inside, homedir(), '~', '~/');
}

/**
 * Everything the dossier needs, read from GitHub, git and the ledger.
 * @param {any} result
 * @param {string} repo
 * @param {string | undefined} filesPath
 */
function gather(result, repo, filesPath) {
  const r = ['--repo', repo];
  const ledgerPath = join(resolveFactoryDir(), 'ledger.json');
  const state = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')) : null;
  const previousTag = typeof result.previousTag === 'string' ? result.previousTag : '';
  const gate1 = state?.gates?.gate1?.pr;
  const spec = gate1
    ? ghJson(['pr', 'view', String(gate1), ...r, '--json', 'number,body,mergedAt'])
    : null;
  const warnings = [...(result.warnings ?? [])];
  const feature = previousTag && spec ? readFeature(repo, spec) : null;
  if (feature?.problem) warnings.push(`the approved issues can't be marked: ${feature.problem}`);
  const since =
    feature?.since ??
    (previousTag
      ? ghJson(['release', 'view', previousTag, ...r, '--json', 'publishedAt']).publishedAt
      : null);
  const ships = ghJson([
    'issue',
    'list',
    ...r,
    '--label',
    'factory:task',
    '--state',
    'closed',
    '--limit',
    '1000',
    '--json',
    'number,title,labels,closedAt,stateReason',
  ])
    .filter((/** @type {any} */ i) => !['NOT_PLANNED', 'DUPLICATE'].includes(i.stateReason))
    .filter((/** @type {any} */ i) => !since || i.closedAt >= since)
    .map((/** @type {any} */ i) => ({
      number: i.number,
      title: i.title,
      risk: riskOf(i),
      ...(feature?.issues.has(i.number) ? { approved: true } : {}),
    }))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => a.number - b.number);
  const deferred = ghJson([
    'issue',
    'list',
    ...r,
    '--label',
    'factory:planned',
    '--state',
    'open',
    '--limit',
    '100',
    '--json',
    'number,title',
  ]).sort((/** @type {any} */ a, /** @type {any} */ b) => a.number - b.number);
  const gate1Risks = spec ? sectionItems(spec.body ?? '', 'Known risks') : [];
  let changedFiles;
  if (filesPath) {
    changedFiles = readFileSync(filesPath, 'utf8').split(/\r?\n/).filter(Boolean);
  } else {
    trackAllBranches();
    git(['fetch', '--quiet', 'origin', 'main', 'develop']);
    changedFiles = git(['diff', '--name-only', '--no-renames', 'origin/main...origin/develop'])
      .split('\n')
      .filter(Boolean);
  }
  const mobile = result.platform === 'mobile' ? readMobile(result) : null;
  const extension = result.platform === 'extension' ? readExtension(previousTag) : null;
  const version =
    result.release?.version || JSON.parse(git(['show', 'origin/develop:package.json'])).version;
  const migrations = Array.isArray(result.migrations) ? result.migrations : [];
  return {
    repo,
    version,
    approvedAt: spec?.mergedAt ?? null,
    previousTag,
    ships,
    ciUrl: result.ciUrl ?? '',
    evidence: result.evidence ?? [],
    stagingUrl: result.stagingUrl ?? '',
    sha: result.sha ?? '',
    warnings,
    gate1Risks,
    notes: result.release?.notes ?? [],
    migrations: {
      files: migrations,
      reviewed: (result.checks ?? []).some(
        (/** @type {any} */ c) => c.check === 'migrations' && c.ran,
      ),
    },
    changedFiles,
    budget: budgetFromRuns(state?.runs ?? [], since, ESTIMATES),
    deferred,
    ...(mobile && { mobile }),
    ...(extension && { extension }),
  };
}

/**
 * Opens the release PR, or updates the open one, and records gate2 pending.
 * @param {string} repo
 * @param {string} version
 * @param {string} body
 * @param {string | null} approvedAt when the spec PR merged
 */
function publish(repo, version, body, approvedAt) {
  const r = ['--repo', repo];
  const title = `Release v${version}`;
  /** @type {{ number: number, url: string, createdAt: string }[]} */
  let open = ghJson([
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
    'number,url,createdAt',
  ]);
  /** @type {string[]} */
  const warnings = [];
  // One from before this cycle's spec PR merged counts as an earlier cycle's, so its merge would
  // never pass Gate 2 for this one.
  if (approvedAt && open.length && open[0].createdAt < approvedAt) {
    const old = open[0].number;
    ghRun(['api', '-X', 'PATCH', `repos/${repo}/pulls/${old}`, '-f', 'state=closed']);
    warnings.push(`closed release PR #${old}, opened before the spec PR was merged`);
    open = [];
  }
  let pr;
  let url;
  const created = open.length === 0;
  if (created) {
    url = ghRun(
      [
        'pr',
        'create',
        ...r,
        '--base',
        'main',
        '--head',
        'develop',
        '--title',
        title,
        '--body-file',
        '-',
        '--label',
        'factory:release',
      ],
      { input: body },
    ).trim();
    pr = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
  } else {
    ({ number: pr, url } = open[0]);
    ghRun(
      [
        'pr',
        'edit',
        String(pr),
        ...r,
        '--title',
        title,
        '--body-file',
        '-',
        '--add-label',
        'factory:release',
      ],
      { input: body },
    );
  }
  const warning = ledger(['gate', 'gate2', 'pending', '--pr', String(pr)]);
  if (warning) warnings.push(warning);
  return { pr, url, created, warnings };
}

/** @param {string[]} argv */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        result: { type: 'string' },
        repo: { type: 'string' },
        out: { type: 'string' },
        files: { type: 'string' },
        publish: { type: 'boolean', default: false },
        check: { type: 'string' },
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
  if (values.check) {
    let text;
    try {
      text = readFileSync(values.check, 'utf8');
    } catch (err) {
      print({
        ok: false,
        problems: [`can't read ${values.check}: ${/** @type {Error} */ (err).message}`],
      });
      return 1;
    }
    const problems = checkDossier(text);
    print({ ok: problems.length === 0, version: dossierVersion(text), problems });
    return problems.length ? 1 : 0;
  }
  if (!values.result) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  let result;
  try {
    result = JSON.parse(readFileSync(values.result, 'utf8'));
  } catch (err) {
    print({
      ok: false,
      problems: [`can't read the result: ${/** @type {Error} */ (err).message}`],
    });
    return 1;
  }
  if (result?.status !== 'pass' || (result.blocking ?? []).length > 0) {
    print({
      ok: false,
      problems: [
        `Verify didn't pass (status ${result?.status}); the release PR never opens with a blocking finding`,
      ],
    });
    return 1;
  }
  const repo = values.repo ?? result.repo;
  if (typeof repo !== 'string' || !repo.includes('/')) {
    process.stderr.write(`--repo <owner/name> is needed when the result has no repo\n${USAGE}\n`);
    return 2;
  }
  try {
    const input = gather(result, repo, values.files);
    const text = renderDossier(input);
    const body = result.platform === 'extension' ? withoutFolders(text, result.preview) : text;
    const problems = checkDossier(body);
    if (problems.length) {
      print({ ok: false, version: input.version, problems });
      return 1;
    }
    if (values.out) writeFileSync(values.out, body);
    const out = {
      ok: true,
      version: input.version,
      problems: [],
      out: values.out ?? null,
      ...(values.out ? {} : { body }),
      ...(values.publish
        ? publish(repo, input.version, body, input.approvedAt)
        : { pr: null, warnings: [] }),
    };
    print(out);
    return 0;
  } catch (err) {
    print({ ok: false, problems: [/** @type {Error} */ (err).message] });
    return err instanceof GitHubUnavailableError ? 4 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

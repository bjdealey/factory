#!/usr/bin/env node
// @ts-check
// The ship contract's `preview` step for an extension: is the extension, built from <sha>, ready to check?
// There is nowhere to deploy one, so this builds the commit in a folder of its own, a detached git worktree
// under .factory/preview/, runs the product's own package check on it, and starts it in Chromium.
//
// It leaves the checkout, its index and its branches alone, and reads nothing from GitHub. It removes the
// worktrees that it made for other commits, and nothing else. Whatever isn't clearly a pass isn't ready.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { pnpmInstall } from './lib/pnpm.mjs';

const USAGE = `usage: node preview-extension.mjs --sha <sha> [--keep]
  --sha    the commit to build, in full. It must be in this repo: fetch it first
  --keep   leave the previews of other commits where they are
Run it in the product repo. Prints {"kind":"folder","url":"","path":…,"dist":…,"sha":…,"ready":true|false,"detail":…}
exit codes: 0 ready, 1 not ready (detail says why), 2 bad usage, or not a commit of this repo`;

const BROWSERS = fileURLToPath(new URL('./browsers.mjs', import.meta.url));
const MINUTES = 60_000;

/**
 * Loads the extension as the flows do, with no way to the internet, and waits for its worker. A worker that throws
 * while it starts looks healthy, so this also reads what the factory's recorder kept.
 */
const START = `
const { chromium } = require('@playwright/test');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const dist = process.argv[1];
(async () => {
  const profile = mkdtempSync(join(tmpdir(), 'extension-preview-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      args: ['--disable-extensions-except=' + dist, '--load-extension=' + dist,
        '--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server'],
    });
    const mine = () => context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension:'));
    const worker = mine() ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }).catch(() => mine()));
    if (!worker) throw new Error('Chromium started no service worker for it');
    await new Promise((done) => setTimeout(done, 500));
    const errors = await worker.evaluate(() => globalThis.__factoryErrors ?? ["the factory's recorder isn't in it"]);
    if (errors.length) throw new Error('its service worker failed while it started: ' + errors.join('; ')
      + ' (it has no network here, so a request that it makes as it starts fails, and it must handle that)');
  } finally {
    await context?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
})().catch((error) => { process.stderr.write(error.message); process.exitCode = 1; });
`;

/** Why the commit isn't ready. */
class NotReady extends Error {}

/** @param {string} path */
const posix = (path) => path.replaceAll('\\', '/');
/** Paths as git and Node each write them, made comparable. @param {string} path */
const same = (path) => {
  const long = posix(existsSync(path) ? realpathSync.native(path) : resolve(path));
  return process.platform === 'win32' ? long.toLowerCase() : long;
};

/** The end of what a command said. @param {{ stdout?: string | null, stderr?: string | null, error?: Error }} r */
function said(r) {
  const text =
    `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim() || r.error?.message || 'it said nothing';
  return text.split('\n').slice(-12).join('\n').slice(-1500);
}

/** @param {string[]} args @param {string} cwd */
const git = (args, cwd) =>
  spawnSync('git', ['-c', 'core.longpaths=true', ...args], { cwd, encoding: 'utf8' });

/** @param {string[]} args @param {string} cwd @param {string} what */
function mustGit(args, cwd, what) {
  const r = git(args, cwd);
  if (r.status !== 0) throw new NotReady(`${what}: ${said(r)}`);
  return r.stdout;
}

/**
 * The previews that git knows, by commit, and whether each is locked: worktrees directly in .factory/preview/ whose folder is named after one.
 * @param {string} root
 */
function previews(root) {
  const base = `${same(join(root, '.factory', 'preview'))}/`;
  /** @type {Map<string, { path: string, locked: boolean }>} */
  const found = new Map();
  const list = mustGit(
    ['worktree', 'list', '--porcelain', '-z'],
    root,
    "git can't list its worktrees",
  );
  // Each worktree is some fields and an empty one.
  for (const entry of list.split('\0\0')) {
    const fields = entry.split('\0');
    const field = fields.find((one) => one.startsWith('worktree ')) ?? '';
    const path = field.slice('worktree '.length);
    const name = same(path).startsWith(base) ? same(path).slice(base.length) : '';
    if (/^[0-9a-f]{40}$/.test(name)) {
      const locked = fields.some((one) => /^locked\b/.test(one));
      found.set(name, { path, locked });
    }
  }
  return found;
}

/** @param {string} root @param {string} path  one that previews() gave */
function remove(root, path) {
  // Node first: git can't delete the long paths in node_modules on Windows. Links in there aren't followed.
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  mustGit(['worktree', 'remove', '--force', path], root, `the preview ${path} can't be removed`);
}

/** Whether a preview is that commit, with nothing changed. @param {string} path @param {string} sha */
function isWhole(path, sha) {
  if (!existsSync(join(path, '.git'))) return false;
  const head = git(['rev-parse', 'HEAD'], path);
  // Files that git was told to take as unchanged.
  const hidden = git(['ls-files', '-v'], path)
    .stdout.split('\n')
    .some((line) => /^[a-zS]/.test(line));
  const status = git(['status', '--porcelain', '--untracked-files=all'], path);
  return !hidden && head.stdout.trim() === sha && status.status === 0 && !status.stdout.trim();
}

/**
 * Builds the commit and checks what came out. Throws NotReady.
 * @param {string} root @param {string} sha @param {boolean} keep
 */
function preview(root, sha, keep) {
  const path = join(root, '.factory', 'preview', sha);
  const known = previews(root);
  // Somebody locked it to keep it.
  if (!keep)
    for (const [other, one] of known) if (other !== sha && !one.locked) remove(root, one.path);

  const mine = known.get(sha);
  if (mine && !isWhole(mine.path, sha)) {
    if (mine.locked)
      throw new NotReady(
        `${mine.path} has changes, and is locked. Run: git worktree unlock "${mine.path}"`,
      );
    remove(root, mine.path);
  }
  if (!mine && existsSync(path))
    throw new NotReady(
      `${path} is there, and git doesn't know it as a worktree. Move it away first`,
    );
  if (!existsSync(path))
    mustGit(
      ['worktree', 'add', '--detach', '--quiet', path, sha],
      root,
      "git can't check the commit out",
    );

  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, CI: 'true', FACTORY_SHA: sha };
  delete env.NODE_ENV; // production would leave out what builds it
  // Every time, also in a worktree that's used again: it's quick when the lockfile is what's installed.
  const failed = pnpmInstall(path, env, ['--frozen-lockfile']);
  if (failed) throw new NotReady(failed);

  const app = join(path, 'apps', 'extension');
  const dist = join(app, 'dist');
  // By their paths: a script in package.json can be changed by any PR.
  const node = (/** @type {string[]} */ args, cwd = path, more = {}) =>
    spawnSync(process.execPath, args, {
      ...{ cwd, env: { ...env, ...more }, encoding: 'utf8', timeout: 5 * MINUTES },
    });
  const built = node([join(app, 'scripts', 'build.mjs')]);
  if (built.status !== 0) throw new NotReady(`the build failed:\n${said(built)}`);

  const checked = node([join(app, 'scripts', 'check-package.mjs'), dist, '--sha', sha]);
  let result;
  try {
    result = JSON.parse(checked.stdout);
  } catch {
    throw new NotReady(`the package check failed: ${said(checked)}`);
  }
  if (checked.status !== 0 || result?.ok !== true) {
    const problems = Array.isArray(result?.problems) ? result.problems : [];
    const lines = problems.map((/** @type {any} */ p) => `${p?.rule}: ${p?.detail}`);
    throw new NotReady(`the package check found:\n${lines.join('\n') || said(checked)}`);
  }

  let browsers = {};
  if (env.CLAUDE_CODE_REMOTE === 'true') {
    const found = node([BROWSERS, '--channel', 'chromium', path]);
    if (found.status !== 0) throw new NotReady(said(found));
    if (found.stdout.trim()) browsers = { PLAYWRIGHT_BROWSERS_PATH: found.stdout.trim() };
  }
  const started = node(['-e', START, dist], app, browsers);
  if (started.status !== 0) {
    if (/Executable doesn't exist/.test(started.stderr))
      throw new NotReady(
        "Chromium isn't installed for this product's Playwright. Run: pnpm --filter ./apps/extension exec playwright install chromium",
      );
    throw new NotReady(`it doesn't start in Chromium: ${said(started)}`);
  }
}

/** @param {string[]} argv */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { sha: { type: 'string' }, keep: { type: 'boolean', default: false } },
    }));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n${USAGE}\n`);
    return 2;
  }
  const { sha, keep } = values;
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const from = resolve(process.env.CLAUDE_PROJECT_DIR || '.');
  const top = git(['rev-parse', '--show-toplevel'], from);
  if (top.status !== 0 || git(['cat-file', '-e', `${sha}^{commit}`], from).status !== 0) {
    process.stderr.write(
      `${sha} isn't a commit of the repo in ${from}. Fetch it first\n${USAGE}\n`,
    );
    return 2;
  }
  const root = resolve(top.stdout.trim());
  let detail = 'built from this commit, passed the package check and started in Chromium';
  let ready = true;
  try {
    preview(root, sha, keep);
  } catch (error) {
    ready = false;
    detail = error instanceof Error ? error.message : String(error);
  }
  const path = `.factory/preview/${sha}`;
  const dist = posix(join(root, path, 'apps', 'extension', 'dist'));
  process.stdout.write(
    `${JSON.stringify({ kind: 'folder', url: '', path, dist, sha, ready, detail }, null, 2)}\n`,
  );
  return ready ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

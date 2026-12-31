#!/usr/bin/env node
// @ts-check
// Prints the folder Playwright should take its browsers from, for a product's own Playwright.
//
// A cloud session has one Chromium build, and the network doesn't allow downloading another. A
// product's Playwright looks for the build of its own version, under a path that names it, and
// has no setting for another. So when that build is missing, this makes a folder under .factory/
// where the expected path is a link to the Chromium that's there, and checks that it starts.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const USAGE = `usage: node browsers.mjs [--channel <name>] [product folder]
Prints the folder to use as PLAYWRIGHT_BROWSERS_PATH, or nothing when none is needed.
  --channel   start Playwright with this channel, whose program is at another path: chromium for an extension
exit codes: 0 Playwright starts Chromium with that, 1 it doesn't, 2 bad usage`;

const LAUNCH = `const channel = process.argv[1];
require('@playwright/test').chromium.launch(channel ? { channel } : {}).then((b) => b.close())
  .catch((err) => { process.stderr.write(err.message); process.exitCode = 1; })`;

/**
 * Starts the product's own Playwright, which reads its environment only once, in a process of
 * its own. Returns what went wrong, if anything.
 * @param {string} dir @param {string} browsers @param {string} channel
 */
function launch(dir, browsers, channel) {
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers };
  const out = spawnSync(process.execPath, ['-e', LAUNCH, ...(channel ? [channel] : [])], {
    ...{ cwd: dir, env, encoding: 'utf8', timeout: 60_000 },
  });
  return out.status === 0 ? '' : out.stderr || out.error?.message || 'it stopped';
}

/** @param {string[]} argv */
function main(argv) {
  let channel = '';
  if (argv[0] === '--channel') {
    channel = /^[a-z][a-z-]*$/.test(argv[1] ?? '') ? argv[1] : '';
    argv = channel ? argv.slice(2) : ['--channel'];
  }
  if (argv.length > 1 || argv[0]?.startsWith('-')) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const dir = resolve(argv[0] ?? process.env.CLAUDE_PROJECT_DIR ?? '.');
  // An extension's Playwright is its app's own, and not the repo's.
  const app = join(dir, 'apps', 'extension');
  const from = channel && existsSync(app) ? app : dir;
  const installed = process.env.PLAYWRIGHT_BROWSERS_PATH ?? '';
  const ours = join(dir, '.factory', 'browsers');
  let used = installed;
  let trouble = '';
  // One try as things are, then one for each build that turns out to be missing.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    trouble = launch(from, used, channel);
    if (!trouble) {
      if (used) process.stdout.write(`${used}\n`);
      return 0;
    }
    const missing = /Executable doesn't exist at (.+)/.exec(trouble)?.[1].trim();
    const inside = missing && used ? relative(used, missing) : '..';
    const browser = join(installed, 'chromium');
    if (inside.startsWith('..') || isAbsolute(inside) || !existsSync(browser)) break;
    used = ours;
    const link = join(ours, inside);
    mkdirSync(dirname(link), { recursive: true });
    rmSync(link, { force: true });
    symlinkSync(browser, link);
  }
  process.stderr.write(
    `browsers: Playwright can't start Chromium here (${trouble.trim().split('\n')[0]})\n`,
  );
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

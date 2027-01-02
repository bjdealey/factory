#!/usr/bin/env node
// @ts-check
// Prints the folder Playwright should take its browsers from, for a product's own Playwright.
//
// A cloud session has one Chromium build, and the network doesn't allow downloading another. A
// product's Playwright looks for the build of its own version, under a path that names it, and
// has no setting for another. So when that build is missing, this makes a folder under .factory/
// where the expected path is a link to the Chromium that's there, and checks that it starts.
//
// A mobile product has no Playwright. One that `--install` puts in .factory/playwright is used then.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ProductError, readProduct } from './lib/product.mjs';

const USAGE = `usage: node browsers.mjs [--install] [--channel <name>] [product folder]
       node browsers.mjs --picture <address or file> --to <file.png> --size <width>x<height>
Prints the folder to use as PLAYWRIGHT_BROWSERS_PATH, or nothing when none is needed.
  --install   first get what is missing: Playwright, in .factory/playwright, when the product has none, and Chromium
  --channel   start Playwright with this channel, whose program is at another path: chromium for an extension
  --picture   take a picture of a page, at scale 2, with the Playwright of the product in this folder
exit codes: 0 Playwright starts Chromium with that, or the picture is there, 1 it doesn't, or isn't, 2 bad usage`;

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

/** The file of a folder's Playwright, or ''. @param {string} dir */
function playwrightIn(dir) {
  try {
    return createRequire(join(dir, 'from-here.js')).resolve('@playwright/test');
  } catch {
    return '';
  }
}

/** Where the Playwright of a product that has none of its own goes. Git ignores it. @param {string} dir */
const spare = (dir) => join(dir, '.factory', 'playwright');

/**
 * Finds the product's Playwright, and the browsers that it starts Chromium from.
 * @param {string} dir  the product @param {string} [channel]
 * @returns {{ from: string, browsers: string, trouble: string }} the folder that has Playwright, the folder for
 *   PLAYWRIGHT_BROWSERS_PATH ('' when none is needed), and why Chromium doesn't start, or ''
 */
export function findBrowsers(dir, channel = '') {
  // An extension's Playwright is its app's own, and not the repo's.
  const app = join(dir, 'apps', 'extension');
  const own = channel && existsSync(app) ? app : dir;
  const from = !playwrightIn(own) && playwrightIn(spare(dir)) ? spare(dir) : own;
  const installed = process.env.PLAYWRIGHT_BROWSERS_PATH ?? '';
  const ours = join(dir, '.factory', 'browsers');
  let browsers = installed;
  let trouble = '';
  // One try as things are, then one for each build that turns out to be missing.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    trouble = launch(from, browsers, channel);
    if (!trouble) return { from, browsers, trouble };
    const missing = /Executable doesn't exist at (.+)/.exec(trouble)?.[1].trim();
    const inside = missing && browsers ? relative(browsers, missing) : '..';
    const browser = join(installed, 'chromium');
    if (inside.startsWith('..') || isAbsolute(inside) || !existsSync(browser)) break;
    browsers = ours;
    const link = join(ours, inside);
    try {
      mkdirSync(dirname(link), { recursive: true });
      rmSync(link, { force: true });
      symlinkSync(browser, link);
    } catch (err) {
      trouble = /** @type {Error} */ (err).message;
      break;
    }
  }
  const why = playwrightIn(from) ? trouble.trim().split('\n')[0] : 'there is no Playwright here';
  return { from, browsers: installed, trouble: why };
}

/** An extension has the browser that its own flows use. @param {string} root */
export function channelOf(root) {
  try {
    return readProduct(root)?.platforms?.includes('extension') ? 'chromium' : '';
  } catch (err) {
    if (err instanceof ProductError) return '';
    throw err;
  }
}

/** There is no browser. The message says why. */
export class NoBrowser extends Error {}

/**
 * Starts Chromium with the product's Playwright, in this process.
 * @param {string} dir  the product @param {string} [channel]
 * @returns {Promise<any>} Playwright's browser. Throws NoBrowser when there is none
 */
export async function startChromium(dir, channel = '') {
  const { from, browsers, trouble } = findBrowsers(dir, channel);
  if (trouble) throw new NoBrowser(trouble);
  // Playwright reads it once, when it's loaded.
  if (browsers) process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
  const { chromium } = createRequire(join(from, 'from-here.js'))('@playwright/test');
  try {
    return await chromium.launch(channel ? { channel } : {});
  } catch (err) {
    throw new NoBrowser(/** @type {Error} */ (err).message.split('\n')[0]);
  }
}

/**
 * The command that puts a browser there, for any shell: one program, with its paths in double quotes.
 * @param {string} dir @param {string} [channel]
 */
export function installCommand(dir, channel = '') {
  const path = (/** @type {string} */ text) => `"${text.replaceAll('\\', '/')}"`;
  const script = path(fileURLToPath(import.meta.url));
  return `node ${script} --install ${channel ? `--channel ${channel} ` : ''}${path(dir)}`;
}

/**
 * Gets Playwright when there is none, and then Chromium when it still doesn't start. What they say goes to stderr.
 * FACTORY_NPM_BIN replaces npm in tests.
 * @param {string} dir @param {string} channel
 */
function install(dir, channel) {
  /** @type {import('node:child_process').SpawnSyncOptions} */
  const shown = { stdio: ['ignore', 2, 2], timeout: 600_000 };
  let found = findBrowsers(dir, channel);
  if (found.trouble && !playwrightIn(found.from)) {
    const cwd = spare(dir);
    mkdirSync(cwd, { recursive: true });
    // Its own package, or npm would look for one further up, and change the product's.
    writeFileSync(join(cwd, 'package.json'), '{ "private": true }\n');
    const args = ['install', '--no-audit', '--no-fund', '@playwright/test@1'];
    const bin = process.env.FACTORY_NPM_BIN;
    if (bin) spawnSync(process.execPath, [bin, ...args], { ...shown, cwd });
    else if (process.platform === 'win32')
      spawnSync(['npm', ...args].join(' '), { ...shown, cwd, shell: true });
    else spawnSync('npm', args, { ...shown, cwd });
    found = findBrowsers(dir, channel);
  }
  const playwright = found.trouble && playwrightIn(found.from);
  if (!playwright) return found;
  const build = channel ? ['--no-shell', 'chromium'] : ['chromium'];
  spawnSync(process.execPath, [join(dirname(playwright), 'cli.js'), 'install', ...build], {
    ...{ ...shown, cwd: found.from },
  });
  return findBrowsers(dir, channel);
}

/**
 * Takes the picture of a page as it first shows, twice as sharp.
 * @param {string[]} argv @param {string} root
 */
async function takePicture(argv, root) {
  let address = '';
  let to, size;
  try {
    const text = /** @type {const} */ ({ type: 'string' });
    const { values } = parseArgs({ args: argv, options: { picture: text, to: text, size: text } });
    const from = values.picture ?? '';
    to = values.to;
    size = /^(\d{2,4})x(\d{2,4})$/.exec(values.size ?? '');
    if (/^https?:\/\//i.test(from)) address = from;
    else if (from && existsSync(from)) address = pathToFileURL(resolve(from)).href;
  } catch {
    // The usage says what is right.
  }
  if (!address || !to?.endsWith('.png') || !size) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const channel = channelOf(root);
  let browser;
  try {
    browser = await startChromium(root, channel);
    const viewport = { width: Number(size[1]), height: Number(size[2]) };
    const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
    const answer = await page.goto(address, { waitUntil: 'load', timeout: 45_000 });
    if (answer && answer.status() >= 400) throw new Error(`it answered ${answer.status()}`);
    // What a page fetches once it has loaded.
    await page.waitForTimeout(address.startsWith('file:') ? 300 : 3000);
    mkdirSync(dirname(resolve(to)), { recursive: true });
    await page.screenshot({ path: to });
    return 0;
  } catch (err) {
    const [line] = /** @type {Error} */ (err).message.split('\n');
    const way =
      err instanceof NoBrowser
        ? `no browser (${line}). This puts one there:\n${installCommand(root, channel)}`
        : `${address}: ${line}`;
    process.stderr.write(`browsers: there's no picture: ${way}\n`);
    return 1;
  } finally {
    await browser?.close();
  }
}

/** @param {string[]} argv */
async function main(argv) {
  if (argv.some((arg) => /^--picture(?:=|$)/.test(arg))) return takePicture(argv, resolve('.'));
  const installs = argv[0] === '--install';
  if (installs) argv = argv.slice(1);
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
  const { browsers, trouble } = installs ? install(dir, channel) : findBrowsers(dir, channel);
  if (trouble) {
    process.stderr.write(`browsers: Playwright can't start Chromium here (${trouble})\n`);
    return 1;
  }
  if (browsers) process.stdout.write(`${browsers}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}

#!/usr/bin/env node
// @ts-check
// Checks the drawn screens in spec/design/, and makes their pictures (spec/interfaces.md, "scripts/check-design.mjs").
// The owner approves the pictures, so each must be of the page that Build gets.
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { findBrowsers, installCommand } from './browsers.mjs';
import {
  DESIGN_DIR,
  DIGESTS_FILE,
  SHARP,
  checkDesign,
  digestOf,
  pngSize,
  readDigests,
} from './lib/design.mjs';
import { writeFileAtomic } from './lib/fs-atomic.mjs';

const USAGE = `usage: node check-design.mjs [--make] [--root <product>]
  Prints JSON: {ok, problems: [{file, problem}], screens, controls: [{control, screen, does}]}.
  --make   first make the pictures that are missing or older than their page
  --root   the product's folder, if it isn't this one
exit codes: 0 the design is whole, or there is none, 1 problems, 2 bad usage,
  3 no browser to make the pictures with. stderr names the command that puts one there`;

/** @typedef {import('./lib/design.mjs').OldPicture} OldPicture */
/** @typedef {import('./lib/design.mjs').Problem} Problem */

/** There is no browser. The message says why. */
export class NoBrowser extends Error {}

/**
 * Makes pictures, and writes those of each page that asked for nothing, with the page's digest.
 * @param {string} root @param {OldPicture[]} old @param {string} channel
 * @returns {Promise<Problem[]>}
 */
export async function makePictures(root, old, channel) {
  const { from, browsers, trouble } = findBrowsers(root, channel);
  if (trouble) throw new NoBrowser(trouble);
  // Playwright reads it once, when it's loaded.
  if (browsers) process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
  const { chromium } = createRequire(join(from, 'from-here.js'))('@playwright/test');
  let browser;
  try {
    browser = await chromium.launch(channel ? { channel } : {});
  } catch (err) {
    throw new NoBrowser(/** @type {Error} */ (err).message.split('\n')[0]);
  }
  /** @type {Problem[]} */
  const problems = [];
  try {
    for (const one of old) {
      try {
        const bytes = readFileSync(join(root, one.page));
        const html = bytes.toString('utf8');
        /** @type {Set<string>} */
        const asked = new Set();
        const made = [];
        for (const { file, dark } of one.pictures)
          made.push({ file, png: await takePicture(browser, html, { ...one, dark }, asked) });
        for (const address of asked)
          problems.push({
            file: one.page,
            problem: `it asked for ${address.slice(0, 200)} while its picture was made. Put what it needs in the page`,
          });
        if (asked.size) continue;
        for (const { file, png } of made) writeFileSync(join(root, file), png);
        for (const file of one.remove) rmSync(join(root, file), { force: true });
        saveDigest(root, one.page, digestOf(bytes));
      } catch (err) {
        const [line] = /** @type {Error} */ (err).message.split('\n');
        problems.push({ file: one.page, problem: `its picture can't be made: ${line}` });
      }
    }
  } finally {
    await browser.close();
  }
  return problems;
}

/**
 * One picture of a whole page, twice as sharp, with scripts off. It gets the page itself and nothing else.
 * @param {any} browser  Playwright's @param {string} html
 * @param {{ width: number, height: number, dark: boolean }} look
 * @param {Set<string>} asked  gets the addresses that the page asked for
 * @returns {Promise<Buffer>}
 */
async function takePicture(browser, html, { width, height, dark }, asked) {
  const context = await browser.newContext({
    ...{ viewport: { width, height }, deviceScaleFactor: SHARP, javaScriptEnabled: false },
    ...{ colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce', serviceWorkers: 'block' },
  });
  try {
    let given = false;
    await context.route('**/*', async (/** @type {any} */ route) => {
      if (!given) {
        given = true;
        await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
        return;
      }
      asked.add(route.request().url());
      await route.abort();
    });
    const page = await context.newPage();
    // No such host exists, so nothing can answer if a request ever got past the route.
    await page.goto('http://design.invalid/', { waitUntil: 'load', timeout: 30_000 });
    const how = { fullPage: true, animations: 'disabled', timeout: 30_000 };
    const whole = await page.screenshot(how);
    const size = pngSize(whole);
    if (!size) throw new Error("the browser's picture isn't a PNG");
    if (size.width === width * SHARP) return whole;
    // What doesn't fit makes a whole page wider than the screen. The screen shows no more than its own width.
    const clip = { x: 0, y: 0, width, height: size.height / SHARP };
    return await page.screenshot({ ...how, clip });
  } finally {
    await context.close();
  }
}

/** @param {string} root @param {string} page @param {string} digest */
function saveDigest(root, page, digest) {
  /** @type {Record<string, unknown>} */
  let digests = {};
  try {
    digests = readDigests(root);
  } catch {
    // One that can't be read says nothing about any picture, and every one is made again.
  }
  digests[basename(page)] = digest;
  const sorted = Object.fromEntries(Object.entries(digests).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileAtomic(join(root, DIGESTS_FILE), `${JSON.stringify(sorted, null, 2)}\n`);
}

/** @param {string[]} argv */
async function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { make: { type: 'boolean', default: false }, root: { type: 'string' } },
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  const root = resolve(values.root ?? '.');
  if (values.root === '' || !statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    process.stderr.write(`there is no folder ${root}\n${USAGE}\n`);
    return 2;
  }

  let design = checkDesign(root);
  /** @type {Problem[]} */
  let failed = [];
  let noBrowser = '';
  if (!design.found)
    process.stderr.write(
      `check-design: there is no ${DESIGN_DIR}/ here, so there's nothing to check\n`,
    );
  if (values.make && design.old.length) {
    const channel = design.extension ? 'chromium' : '';
    try {
      failed = await makePictures(root, design.old, channel);
      design = checkDesign(root);
    } catch (err) {
      if (!(err instanceof NoBrowser)) throw err;
      noBrowser = `check-design: no browser to make pictures with (${err.message}). This puts one there:\n${installCommand(root, channel)}\n`;
    }
  }
  const problems = [...failed, ...design.problems];
  const { screens, controls } = design;
  process.stdout.write(
    `${JSON.stringify({ ok: !problems.length, problems, screens, controls }, null, 2)}\n`,
  );
  process.stderr.write(noBrowser);
  if (noBrowser) return 3;
  return problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await main(process.argv.slice(2));

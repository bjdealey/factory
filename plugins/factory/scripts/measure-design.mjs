#!/usr/bin/env node
// @ts-check
// Says whether the rebuild of a reference screen matches it (spec/interfaces.md, "scripts/measure-design.mjs").
// Nobody's eye decides: the look goes on from the reference's measurements only once these have been understood.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { NoBrowser, channelOf, installCommand, startChromium } from './browsers.mjs';
import { MATCH, isMatch } from './lib/design.mjs';

const USAGE = `usage: node measure-design.mjs --reference <file> --reference-scale <n> --rebuild <file> --rebuild-scale <n> --parts <json>
  Run it in the product's folder. Prints JSON: {ok, parts, within, limit, off: [{name, left, top, width, height, why?}]}.
  stderr has what it measured, a line for each part.
  --reference, --rebuild   a PNG, JPEG or WebP picture
  --…-scale                how many of its pixels make one CSS pixel
  --parts                  [{"name": "title", "box": [x, y, width, height]}] in CSS pixels, or a file with that. One box
                           holds the part in both pictures, with some background on every side
exit codes: 0 it matches, 1 it doesn't, 2 bad usage, 3 no browser to read the pictures with. stderr names the
  command that puts one there, 4 a picture can't be read, or a part has nothing in it`;

/** What differs less than this from the background is the noise of a lossy picture. The palest cards differ by 6. */
const NOISE = 6;
/** The share of a part's strongest difference that is part of it. Less is a soft edge, or a speck beside dark text. */
const SHARE = 0.2;
/** Two pictures are one if fewer than this share of their pixels differ by more than this: one saved again, or touched up. */
const COPY = { difference: 32, share: 0.0005 };

/** @typedef {{ name: string, box: [number, number, number, number] }} Part */
/** @typedef {{ left: number, top: number, width: number, height: number }} Edges  in CSS pixels */
/** @typedef {Edges & { background: string, colour: string, cut: boolean }} Measured  `cut`: its box cuts it off */

/** @typedef {{ width: number, height: number, pixels: (area: number[]) => Promise<Buffer> }} Picture */

class BadUsage extends Error {}
class Unreadable extends Error {}

const tenth = (/** @type {number} */ n) => Math.round(n * 10) / 10 || 0;

/** How far apart two pixels are. @param {Uint8Array} a @param {number} i @param {Uint8Array} b @param {number} j */
const apart = (a, i, b, j) =>
  Math.max(Math.abs(a[i] - b[j]), Math.abs(a[i + 1] - b[j + 1]), Math.abs(a[i + 2] - b[j + 2]));

/** The largest group of those with the same key. @template T @param {T[]} all @param {(one: T) => unknown} key */
function commonest(all, key) {
  /** @type {Map<unknown, T[]>} */
  const groups = new Map();
  for (const one of all) {
    const group = groups.get(key(one));
    if (group) group.push(one);
    else groups.set(key(one), [one]);
  }
  return [...groups.values()].reduce((a, b) => (b.length > a.length ? b : a));
}

/**
 * Finds what differs from the colour of the top left pixel.
 * @param {{ width: number, height: number, pixels: Uint8Array }} area  four bytes for each pixel
 * @returns {{ left: number, top: number, right: number, bottom: number, background: string, colour: string } | null}
 *   `right` and `bottom` are the first pixels after it. `colour` is the commonest that differs strongly. Null when nothing does
 */
export function findInk({ width, height, pixels }) {
  const difference = (/** @type {number} */ i) => apart(pixels, i, pixels, 0);
  let most = 0;
  for (let i = 0; i < pixels.length; i += 4) most = Math.max(most, difference(i));
  if (most < NOISE) return null;
  const least = Math.max(NOISE, most * SHARE);
  let [left, top, right, bottom] = [width, height, 0, 0];
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      if (difference((y * width + x) * 4) >= least) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + 1);
        bottom = y + 1;
      }
  const hex = (/** @type {number} */ i) =>
    `#${Buffer.from(pixels.subarray(i, i + 3)).toString('hex')}`;
  // The edge of a letter is a mixture, and can differ more than the letter does. First those that are nearly alike, since
  // a lossy picture has hardly two the same.
  const strong = [];
  for (let i = 0; i < pixels.length; i += 4) if (difference(i) >= most * 0.75) strong.push(i);
  const alike = commonest(
    strong,
    (i) => ((pixels[i] >> 4) << 8) | ((pixels[i + 1] >> 4) << 4) | (pixels[i + 2] >> 4),
  );
  const [colour] = commonest(alike, hex);
  return { left, top, right, bottom, background: hex(0), colour: hex(colour) };
}

/** Runs in the browser: keeps the picture there, and gives its size. @param {string} base64 */
async function load(base64) {
  const page = /** @type {any} */ (globalThis);
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  try {
    page.picture = await page.createImageBitmap(new Blob([bytes]));
  } catch {
    return null;
  }
  return { width: page.picture.width, height: page.picture.height };
}

/** Runs in the browser: the pixels of one part of that picture, on white. @param {number[]} area */
function cut([x, y, width, height]) {
  const page = /** @type {any} */ (globalThis);
  const canvas = new page.OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.drawImage(page.picture, -x, -y);
  const { data } = context.getImageData(0, 0, width, height);
  let text = '';
  for (let i = 0; i < data.length; i += 8192)
    text += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(text);
}

/**
 * Opens a picture in a page of its own.
 * @param {any} browser  Playwright's @param {string} file @param {Buffer} bytes
 * @returns {Promise<Picture>}
 */
async function open(browser, file, bytes) {
  const page = await browser.newPage();
  const ask = async (/** @type {Function} */ what, /** @type {unknown} */ about) => {
    try {
      return await page.evaluate(what, about);
    } catch (err) {
      const [line] = /** @type {Error} */ (err).message.split('\n');
      throw new Unreadable(`${file} can't be read: ${line}`);
    }
  };
  const size = await ask(load, bytes.toString('base64'));
  if (!size) {
    const start = bytes.toString('latin1', 0, 12);
    const known = /^(?:\x89PNG|\xff\xd8\xff|RIFF[^]{4}WEBP)/.test(start);
    const why = known
      ? 'the browser opens no picture that is this large, or it is damaged'
      : "it isn't a PNG, JPEG or WebP picture";
    throw new Unreadable(`${file} can't be read: ${why}`);
  }
  return {
    ...size,
    pixels: async (area) => Buffer.from(await ask(cut, area), 'base64'),
  };
}

/** Whether one picture is the other, or a copy of it with a few pixels changed. @param {Picture} a @param {Picture} b */
async function isCopy(a, b) {
  const { width, height } = a;
  if (width !== b.width || height !== b.height) return false;
  let other = 0;
  for (let y = 0; y < height; y += 256) {
    const area = [0, y, width, Math.min(256, height - y)];
    const [one, two] = [await a.pixels(area), await b.pixels(area)];
    for (let i = 0; i < one.length; i += 4) if (apart(one, i, two, i) > COPY.difference) other += 1;
    if (other > width * height * COPY.share) return false;
  }
  return true;
}

/**
 * Measures each part in one picture.
 * @param {Picture} picture @param {string} which @param {number} scale @param {Part[]} parts
 * @returns {Promise<{ width: number, measured: Measured[] }>} `width` is the picture's, in CSS pixels
 */
async function measure(picture, which, scale, parts) {
  const measured = [];
  const empty = [];
  for (const { name, box } of parts) {
    const [x, y] = [Math.round(box[0] * scale), Math.round(box[1] * scale)];
    const right = Math.min(picture.width, Math.round((box[0] + box[2]) * scale));
    const bottom = Math.min(picture.height, Math.round((box[1] + box[3]) * scale));
    const [width, height] = [right - x, bottom - y];
    const inside = width > 0 && height > 0;
    const pixels = inside && (await picture.pixels([x, y, width, height]));
    const ink = pixels && findInk({ width, height, pixels });
    if (!ink) {
      empty.push(`"${name}" has nothing in it in the ${which}`);
      continue;
    }
    measured.push({
      left: tenth((x + ink.left) / scale),
      top: tenth((y + ink.top) / scale),
      width: tenth((ink.right - ink.left) / scale),
      height: tenth((ink.bottom - ink.top) / scale),
      ...{ background: ink.background, colour: ink.colour },
      // Cut off alike, two parts would look the same. What ends with the picture itself isn't cut off by its box.
      cut:
        (ink.left === 0 && x > 0) ||
        (ink.top === 0 && y > 0) ||
        (ink.bottom === height && bottom < picture.height),
    });
  }
  if (empty.length) throw new Unreadable(empty.join('\n'));
  return { width: picture.width / scale, measured };
}

/** @param {string} given @returns {Part[]} */
function readParts(given) {
  let parts;
  try {
    parts = JSON.parse(/^\s*[[{]/.test(given) ? given : readFileSync(given, 'utf8'));
  } catch (err) {
    throw new BadUsage(`--parts can't be read: ${/** @type {Error} */ (err).message}`);
  }
  if (!Array.isArray(parts) || !parts.length) throw new BadUsage('--parts needs a list of parts');
  const seen = new Set();
  for (const [i, part] of parts.entries()) {
    const { name, box } = part ?? {};
    if (typeof name !== 'string' || !name.trim()) throw new BadUsage(`part ${i + 1} has no "name"`);
    const numbers = Array.isArray(box) && box.length === 4 && box.every(Number.isFinite);
    if (!numbers || box[0] < 0 || box[1] < 0 || box[2] <= 0 || box[3] <= 0)
      throw new BadUsage(`"${name}" needs a "box" of [x, y, width, height]`);
    for (const key of [name, box.join()])
      if (seen.has(key)) throw new BadUsage(`"${name}" is there twice, or its box is`);
      else seen.add(key);
  }
  return parts;
}

/** @param {string[]} argv */
function readOptions(argv) {
  const text = /** @type {const} */ ({ type: 'string' });
  const options = {
    reference: text,
    'reference-scale': text,
    rebuild: text,
    'rebuild-scale': text,
  };
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { ...options, parts: text } }));
  } catch (err) {
    throw new BadUsage(/** @type {Error} */ (err).message);
  }
  const { reference, rebuild, parts } = values;
  if (!reference || !rebuild || !parts)
    throw new BadUsage('--reference, --rebuild and --parts are needed');
  const scales = [values['reference-scale'], values['rebuild-scale']].map(Number);
  if (!scales.every((n) => n > 0 && Number.isFinite(n)))
    throw new BadUsage('each picture needs its scale, such as 3');
  return { files: [reference, rebuild], scales, parts: readParts(parts) };
}

/** @param {string} file */
function readPicture(file) {
  try {
    return readFileSync(file);
  } catch (err) {
    throw new Unreadable(`${file} can't be read: ${/** @type {Error} */ (err).message}`);
  }
}

const SIDES = /** @type {const} */ (['left', 'top', 'width', 'height']);
const sides = (/** @type {Edges} */ edges) =>
  SIDES.map((side) => `${side} ${edges[side]}`).join(', ');

/** @param {string[]} argv @param {string} root */
async function run(argv, root) {
  const { files, scales, parts } = readOptions(argv);
  const [one, other] = files.map(readPicture);
  const browser = await startChromium(root, channelOf(root));
  let reference, rebuild, same;
  try {
    const pictures = [await open(browser, files[0], one), await open(browser, files[1], other)];
    reference = await measure(pictures[0], 'reference', scales[0], parts);
    rebuild = await measure(pictures[1], 'rebuild', scales[1], parts);
    same = await isCopy(pictures[0], pictures[1]);
  } finally {
    await browser.close();
  }

  /** @type {Map<string, { name: string, off: object | null }>} */
  const counted = new Map();
  const notes = [];
  for (const [i, { name }] of parts.entries()) {
    const [a, b] = [reference.measured[i], rebuild.measured[i]];
    const by = {
      left: tenth(b.left - a.left),
      top: tenth(b.top - a.top),
      width: tenth(b.width - a.width),
      height: tenth(b.height - a.height),
    };
    const line = [a, b].map((m) => `${sides(m)}, ${m.colour} on ${m.background}`);
    process.stderr.write(`${name}: ${line.join(' | rebuild: ')} | off: ${sides(by)}\n`);
    const far = [by.left, by.top, by.height].some((n) => Math.abs(n) > MATCH.limit);
    let why;
    if (a.cut)
      why =
        'in the reference it reaches the edge of its box. Give it a box with background on every side';
    else if (b.cut)
      why =
        "in the rebuild it reaches the edge of its box, and in the reference it doesn't. Move it in the rebuild, and leave the box as it is";
    const result = far || why ? { name, ...by, ...(why && { why }) } : null;
    // Boxes around one thing are one part, however many they are. Its width can't tell them apart: a box may end early.
    const key = [a.left, a.top, a.height].join();
    const before = counted.get(key);
    if (before) notes.push(`"${name}" is the same part as "${before.name}", and counts once`);
    counted.set(key, { name: before?.name ?? name, off: before?.off ?? result });
  }
  const off = [...counted.values()].flatMap((part) => part.off ?? []);
  const match = { parts: counted.size, within: counted.size - off.length, limit: MATCH.limit };
  const ok = isMatch(match) && !same;
  process.stdout.write(`${JSON.stringify({ ok, ...match, off }, null, 2)}\n`);
  if (same) notes.push("it's the same picture twice: this measures it, and is no match");
  if (counted.size < MATCH.parts) notes.push(`a match takes at least ${MATCH.parts} parts`);
  if (Math.abs(reference.width - rebuild.width) > 1)
    notes.push(
      `the reference is ${tenth(reference.width)} wide and the rebuild ${tenth(rebuild.width)}. Is a scale wrong?`,
    );
  for (const note of notes) process.stderr.write(`measure-design: ${note}\n`);
  return ok ? 0 : 1;
}

/** @param {string[]} argv */
async function main(argv) {
  const root = resolve('.');
  try {
    return await run(argv, root);
  } catch (err) {
    const message = `measure-design: ${/** @type {Error} */ (err).message}\n`;
    if (err instanceof BadUsage) {
      process.stderr.write(`${message}${USAGE}\n`);
      return 2;
    }
    if (err instanceof NoBrowser) {
      const command = installCommand(root, channelOf(root));
      process.stderr.write(
        `measure-design: no browser to read the pictures with (${err.message}). This puts one there:\n${command}\n`,
      );
      return 3;
    }
    if (!(err instanceof Unreadable)) throw err;
    process.stderr.write(message);
    return 4;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await main(process.argv.slice(2));

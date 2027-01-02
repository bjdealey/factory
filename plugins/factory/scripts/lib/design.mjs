// @ts-check
// Reads spec/design/ (spec/interfaces.md, "spec/design/"): the screens, their pages and controls, the pictures and
// the reference. Everything that needs the design reads it here. `readScreens` gives each screen's files, and
// `readControls` the controls. Both give null only when the product has no design, and throw when it can't be read.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { isControlId, readPage } from './design-page.mjs';
import { ProductError, readProduct } from './product.mjs';

export const DESIGN_DIR = 'spec/design';
export const SCREENS_FILE = `${DESIGN_DIR}/screens.json`;
export const DIGESTS_FILE = `${DESIGN_DIR}/digests.json`;
export const REFERENCE_FILE = `${DESIGN_DIR}/reference.json`;
export const STATES = ['first-use', 'in-use', 'nothing-found', 'failed'];

/** What a match is: at least this many parts, and this share of them within this many pixels. */
export const MATCH = { parts: 10, share: 0.85, limit: 2 };

/** Whether this is a match, as measure-design.mjs prints one. @param {any} match */
export function isMatch(match) {
  const { parts, within, limit, ok } = match;
  return (
    [parts, within, limit].every((n) => Number.isInteger(n) && n >= 0) &&
    ok !== false &&
    within <= parts &&
    parts >= MATCH.parts &&
    within >= parts * MATCH.share &&
    limit <= MATCH.limit
  );
}

/** @typedef {{ file: string, problem: string }} Problem */
/** @typedef {{ control: string, screen: string, does: string }} Control  its full name is `<screen>.<id>` */
/** @typedef {{ page: string, pictures: string[] }} DrawnState  paths from the product's root */
/**
 * @typedef {object} Screen
 * @property {string} id
 * @property {string} title
 * @property {number | null} width  in CSS pixels
 * @property {Record<string, DrawnState | null>} states
 */
/**
 * @typedef {object} OldPicture  a page whose picture is missing, or isn't of it
 * @property {string} page  a path from the product's root
 * @property {number} width
 * @property {number} height  of the window. A longer page gets a longer picture
 * @property {{ file: string, dark: boolean }[]} pictures  those to make
 * @property {string[]} remove  dark pictures that no one asks for now, and that won't be of the page any more
 */

const isText = (/** @type {unknown} */ value) => typeof value === 'string' && value.trim() !== '';
const isObject = (/** @type {unknown} */ value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const why = (/** @type {unknown} */ err) => (err instanceof Error ? err.message : String(err));

/**
 * What screens.json says, or null when there is none. Throws with the reason when it can't be used.
 * @param {string} root
 * @returns {{ screens: any[], dark: unknown } | null}
 */
export function readDesign(root) {
  let text;
  try {
    text = readFileSync(join(root, SCREENS_FILE), 'utf8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null;
    throw err;
  }
  return parseDesign(text);
}

/** The text of a screens.json. Throws with the reason when it can't be used. @param {string} text */
export function parseDesign(text) {
  const design = JSON.parse(text);
  if (!Array.isArray(design?.screens)) throw new Error('it has no list called "screens"');
  for (const [i, screen] of design.screens.entries()) {
    if (typeof screen?.id !== 'string' || !screen.states || typeof screen.states !== 'object')
      throw new Error(`screen ${i + 1} needs an "id" and its "states"`);
    for (const [state, page] of Object.entries(screen.states))
      if (page !== null && (typeof page !== 'string' || !/^[^\s/\\]+\.html$/.test(page)))
        throw new Error(`${screen.id}'s state "${state}" must be an .html file beside it, or null`);
  }
  return { screens: design.screens, dark: design.dark };
}

/** A page's path, and its pictures'. @param {string} page @param {unknown} dark @returns {DrawnState} */
function drawn(page, dark) {
  const name = `${DESIGN_DIR}/${page.slice(0, -'.html'.length)}`;
  return {
    page: `${name}.html`,
    pictures: [`${name}.png`, ...(dark === true ? [`${name}.dark.png`] : [])],
  };
}

/**
 * The screens of the product's design, each with the files of the states that have a page. Throws
 * with the reason when the design can't be read, and returns null when there is none.
 * @param {string} root
 * @returns {Map<string, { state: string, files: string[] }[]> | null}
 */
export function readScreens(root) {
  const design = readDesign(root);
  if (!design) return null;
  return new Map(
    design.screens.map((screen) => [
      screen.id,
      Object.entries(screen.states).flatMap(([state, name]) => {
        if (name === null) return [];
        const { page, pictures } = drawn(name, design.dark);
        return [{ state, files: [page, ...pictures] }];
      }),
    ]),
  );
}

/**
 * The controls of the product's design, each once, in the order of its screens and pages. Throws with the reason
 * when one can't be read or named, and returns null when there is no design.
 * @param {string} root
 * @returns {Control[] | null}
 */
export function readControls(root) {
  const { found, pageProblems, controls } = checkDesign(root);
  if (!found) return null;
  const [first] = pageProblems;
  if (first) throw new Error(`${first.file}: ${first.problem}`);
  return controls;
}

/** The same for a checkout whose lines end in another way. @param {Buffer} page */
export const digestOf = (page) =>
  createHash('sha256')
    .update(page.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')
    .digest('hex');

/** How many pixels of a picture one pixel of the screen gets, so that it's sharp. */
export const SHARP = 2;

/**
 * The width and height that a PNG's header gives, or null when it isn't one.
 * @param {Buffer} png
 */
export function pngSize(png) {
  const start = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  if (png.length < 24 || !png.subarray(0, 16).equals(start)) return null;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/**
 * Why a picture can't be of its page on a screen of this width, or ''.
 * @param {string} file @param {number} width
 */
function sizeProblem(file, width) {
  const header = Buffer.alloc(24);
  const fd = openSync(file, 'r');
  let size;
  try {
    size = pngSize(header.subarray(0, readSync(fd, header, 0, header.length, 0)));
  } finally {
    closeSync(fd);
  }
  if (!size) return "it isn't a PNG picture";
  if (size.width === width * SHARP) return '';
  return `it's ${size.width / SHARP} wide, and the screen is ${width}`;
}

/** The digests of the pages that the pictures were made from. @param {string} root @returns {Record<string, unknown>} */
export function readDigests(root) {
  const file = join(root, DIGESTS_FILE);
  if (!existsSync(file)) return {};
  const digests = JSON.parse(readFileSync(file, 'utf8'));
  if (!isObject(digests)) throw new Error("it isn't an object");
  return digests;
}

/**
 * What is wrong with reference.json, or ''.
 * @param {string} root
 */
function referenceProblem(root) {
  const file = join(root, REFERENCE_FILE);
  if (!existsSync(file))
    return "it's missing. It says what the look was measured from, or why from nothing";
  let reference;
  try {
    reference = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return `it can't be read: ${why(err)}`;
  }
  if (!isObject(reference)) return "it isn't an object";
  const { source, match } = reference;
  if (source === null)
    return isText(reference.why) ? '' : 'its "source" is null, and no "why" says why there is none';
  if (!isObject(source) || !['product', 'screen', 'why'].every((field) => isText(source[field])))
    return 'its "source" needs a "product", a "screen" and a "why", or must be null';
  if (isText(reference.why)) return '';
  if (!isObject(match)) return 'it has no "match", and no "why" beside "source" that says why not';
  return isMatch(match)
    ? ''
    : `its "match" isn't one: that takes ${MATCH.parts} parts, and ${MATCH.share * 100}% of them at most ${MATCH.limit} pixels off. Say why not in a "why" beside it`;
}

/**
 * The width and height of a screen's window, or why it has none.
 * @param {any} screen @param {string} platform
 * @returns {{ width: number, height: number } | string}
 */
function windowOf(screen, platform) {
  const { width, on } = screen;
  if (width !== undefined && !(Number.isInteger(width) && width >= 100 && width <= 4000))
    return 'its "width" must be a whole number of pixels, from 100 to 4000';
  if (platform === 'mobile') return { width: width ?? 375, height: 812 };
  if (platform !== 'extension' || on === 'site') return { width: width ?? 1280, height: 800 };
  if (width === undefined)
    return 'it needs a "width". An extension\'s popup is as wide as it is drawn, and no platform says how wide';
  // A browser makes a popup as high as what's in it, and at most 800 wide.
  return { width, height: width <= 800 ? 100 : 800 };
}

/**
 * Checks the whole design. Needs no browser.
 * @param {string} root
 * @returns {{
 *   found: boolean, problems: Problem[], pageProblems: Problem[], screens: Screen[], controls: Control[],
 *   old: OldPicture[], extension: boolean,
 * }} `found` is false when there is no design. `pageProblems` are those of `problems` that aren't about pictures
 *   or the reference. `old` leaves out the pages that may not be opened
 */
export function checkDesign(root) {
  /** @type {Problem[]} */
  const pageProblems = [];
  /** @type {Problem[]} */
  const pictureProblems = [];
  /** @type {Screen[]} */
  const screens = [];
  /** @type {Map<string, Control>} */
  const controls = new Map();
  /** @type {Map<string, OldPicture>} */
  const old = new Map();
  let platform = 'web';
  const result = (found = true) => ({
    ...{ found, problems: [...pageProblems, ...pictureProblems], pageProblems, screens },
    ...{
      controls: [...controls.values()],
      old: [...old.values()],
      extension: platform === 'extension',
    },
  });
  const add = (/** @type {string} */ file, /** @type {string} */ problem) => {
    if (!pageProblems.some((p) => p.file === file && p.problem === problem))
      pageProblems.push({ file, problem });
  };

  /** Names as they're written: Windows finds a file in any case, and Linux doesn't. @type {Set<string>} */
  let files;
  let design;
  try {
    const entries = readdirSync(join(root, DESIGN_DIR), { withFileTypes: true });
    files = new Set(entries.filter((e) => e.isFile()).map((e) => `${DESIGN_DIR}/${e.name}`));
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return result(false);
    add(DESIGN_DIR, `it can't be read: ${why(err)}`);
    return result();
  }
  try {
    design = readDesign(root);
    if (!design) throw new Error("it isn't there");
  } catch (err) {
    add(SCREENS_FILE, `it can't be read: ${why(err)}`);
    return result();
  }
  try {
    const platforms = readProduct(root)?.platforms ?? [];
    platform = ['mobile', 'extension'].find((p) => platforms.includes(p)) ?? 'web';
  } catch (err) {
    if (!(err instanceof ProductError)) throw err;
    add('.factory/product.json', err.message);
    return result();
  }
  /** @type {Record<string, unknown>} */
  let digests = {};
  try {
    digests = readDigests(root);
  } catch (err) {
    pictureProblems.push({ file: DIGESTS_FILE, problem: `it can't be read: ${why(err)}` });
  }

  const { dark } = design;
  if (dark !== undefined && typeof dark !== 'boolean')
    add(SCREENS_FILE, '"dark" must be true or false');
  if (!design.screens.length) add(SCREENS_FILE, 'it has no screen');
  const ids = new Set();
  const drawnPages = new Map();
  for (const screen of design.screens) {
    const { id, title, on, states } = screen;
    const wrong = (/** @type {string} */ problem) => add(SCREENS_FILE, `${id}: ${problem}`);
    if (!isControlId(id)) wrong('its id must be letters, digits and hyphens');
    if (ids.has(id)) wrong('another screen has the same id');
    ids.add(id);
    if (!isText(title)) wrong('it has no "title"');
    if (on !== undefined && on !== 'site') wrong('"on" can only be "site"');
    const onSite = on === 'site' && platform === 'extension';
    if (on === 'site' && !onSite) wrong('only an extension has a screen on a site');
    const size = windowOf(screen, platform);
    if (typeof size === 'string') wrong(size);
    /** @type {Screen} */
    const shown = { id, title, width: typeof size === 'string' ? null : size.width, states: {} };
    screens.push(shown);
    for (const state of Object.keys(states))
      if (!STATES.includes(state)) wrong(`"${state}" isn't a state. They are ${STATES.join(', ')}`);

    for (const state of STATES) {
      const name = states[state];
      if (name === undefined) {
        wrong(`its state "${state}" is missing. Give its page, or null and the reason in "why"`);
        continue;
      }
      if (name === null) {
        shown.states[state] = null;
        if (state === 'in-use') wrong('"in-use" can\'t be null: every screen is drawn in use');
        else if (!isText(screen.why?.[state])) wrong(`"why" has no reason for no "${state}"`);
        continue;
      }
      const { page, pictures } = drawn(name, dark);
      shown.states[state] = { page, pictures };
      const other = drawnPages.get(page);
      if (other) add(page, `it's the page of ${other} and of ${id}'s "${state}". Each has its own`);
      if (name.endsWith('.dark.html'))
        add(page, "its name can't end in .dark: that's what the dark pictures are called");
      drawnPages.set(page, `${id}'s "${state}"`);
      if (!files.has(page)) {
        add(page, `it's missing, and is ${id}'s "${state}" in ${SCREENS_FILE}`);
        continue;
      }
      const bytes = readFileSync(join(root, page));
      let html;
      try {
        html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        add(page, "it isn't UTF-8 text");
        continue;
      }
      const read = readPage(html);
      for (const problem of [...read.unsafe, ...read.faults]) add(page, problem);
      if (read.site && !onSite)
        add(page, `it has data-site, which is only for an extension's screen with "on": "site"`);
      for (const one of read.controls) {
        const control = `${id}.${one.id}`;
        const before = controls.get(control);
        if (!before) controls.set(control, { control, screen: id, does: one.does });
        else if (before.does !== one.does)
          add(
            page,
            `its control "${one.id}" does "${one.does}", and elsewhere on this screen it does "${before.does}". Another control needs another id`,
          );
      }

      const current = digests[name] === digestOf(bytes);
      const toMake = [];
      for (const file of pictures) {
        let problem = '';
        if (!files.has(file)) problem = "it's missing";
        else if (!current) problem = `it's older than ${page}`;
        else if (typeof size !== 'string') problem = sizeProblem(join(root, file), size.width);
        if (!problem) continue;
        pictureProblems.push({ file, problem: `${problem}: run check-design.mjs --make` });
        toMake.push({ file, dark: file !== pictures[0] });
      }
      const [, unasked] = drawn(name, true).pictures;
      if (toMake.length && !read.unsafe.length && typeof size !== 'string')
        old.set(page, {
          ...{ page, ...size, pictures: toMake },
          // Its page's new digest would vouch for it, once the design is dark again.
          remove: dark !== true && !current && files.has(unasked) ? [unasked] : [],
        });
    }
  }
  const reference = referenceProblem(root);
  if (reference) pictureProblems.push({ file: REFERENCE_FILE, problem: reference });
  return result();
}

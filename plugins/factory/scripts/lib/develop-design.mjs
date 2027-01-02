// @ts-check
// Copies of the design (spec/interfaces.md, "spec/design/") for the agents to read, as a commit of develop has it or as
// this folder does. Nothing moves the product's checkout to develop, so its own files can be from another branch. And
// the Read tool refuses a page with a font in it, so the copies leave out what is in data: addresses.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DESIGN_DIR, SCREENS_FILE, readControls, readDesign, readScreens } from './design.mjs';
import { resolveFactoryDir } from './paths.mjs';
import { PRODUCT_FILE } from './product.mjs';

/**
 * @typedef {object} DevelopDesign
 * @property {string} folder  has the design's files, at their paths in the repo
 * @property {{ id: string, states: { state: string, files: string[] }[] }[]} screens  each state that has a page, with
 *   the page and its pictures
 */

/** @param {string[]} args @returns {Buffer} */
function git(...args) {
  const out = spawnSync('git', args, { timeout: 120_000, maxBuffer: Infinity });
  if (out.status === 0) return out.stdout;
  const [line] = (out.stderr?.toString() || String(out.error ?? '')).trim().split('\n');
  throw new Error(`git ${args[0]}: ${line}`);
}

/** The files of a commit at these paths, by their names in the repo. @param {string} commit @param {string[]} paths */
function filesAt(commit, ...paths) {
  const listed = git('ls-tree', '-z', '--full-tree', commit, '--', ...paths).toString();
  const blobs = [...listed.matchAll(/100\d{3} blob ([0-9a-f]+)\t([^\0]+)\0/g)];
  return new Map(blobs.map(([, blob, path]) => [path, git('cat-file', 'blob', blob)]));
}

/** Whether a folder has these files as they are here. @param {string} folder @param {Map<string, Buffer>} files */
function holds(folder, files) {
  try {
    return [...files].every(([path, bytes]) => readFileSync(join(folder, path)).equals(bytes));
  } catch {
    return false;
  }
}

/**
 * Writes the files to a folder in one go: reviewers run side by side, and none may open half a picture.
 * @param {string} folder @param {Map<string, Buffer>} files
 */
function putFiles(folder, files) {
  if (holds(folder, files)) return;
  const fresh = `${folder}.${process.pid}.tmp`;
  try {
    for (const [path, bytes] of files) {
      mkdirSync(dirname(join(fresh, path)), { recursive: true });
      writeFileSync(join(fresh, path), bytes);
    }
    try {
      renameSync(fresh, folder);
    } catch {
      // It's there: another one that started at the same time was first, or a file in it was changed.
      if (holds(folder, files)) return;
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
      renameSync(fresh, folder);
    }
  } finally {
    rmSync(fresh, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** The longest line of a copy. Read cuts off one that is much longer. */
const LINE = 500;

/**
 * A page to read, and never to show or to take a picture of: what is in its data: addresses is left out, and its long
 * lines are broken where no word is.
 * @param {string} html
 */
function readable(html) {
  const short = html
    .replace(/(["'])\s*data:(?:[\w.+-]+\/[\w.+-]+)?[;,](?:(?!\1)[^])*\1/gi, '$1data:left-out$1')
    .replace(/\bdata:(?:[\w.+-]+\/[\w.+-]+)?[;,][^\s"'()<>]*/gi, 'data:left-out')
    // Data that is written in another way, such as with an escape in "data".
    .replace(/[\w+/=%-]{2000,}/g, 'left-out');
  return short.split('\n').flatMap(breakLine).join('\n');
}

/** @param {string} line @returns {string[]} */
function breakLine(line) {
  if (line.length <= LINE) return [line];
  const parts = line
    .replace(/>(?=<)/g, '>\n')
    .replace(/\}(?=\S)/g, '}\n')
    .split('\n');
  return parts.flatMap((part) => {
    const lines = [];
    let rest = part;
    while (rest.length > LINE) {
      const space = rest.lastIndexOf(' ', LINE - 1);
      const at = space > 0 ? space + 1 : LINE;
      lines.push(rest.slice(0, at));
      rest = rest.slice(at);
    }
    return [...lines, rest];
  });
}

/**
 * Writes the copies, and says what is in them. Throws with the reason when the design can't be read.
 * @param {Map<string, Buffer>} files
 * @param {{ pictures: boolean }} needs  whether every page must have its pictures
 * @returns {DevelopDesign}
 */
function copyDesign(files, { pictures }) {
  const copies = new Map(
    [...files].map(([path, bytes]) => [
      path,
      path.endsWith('.html') ? Buffer.from(readable(bytes.toString('utf8'))) : bytes,
    ]),
  );
  const hash = createHash('sha256');
  for (const [path, bytes] of copies) hash.update(`${path}\0${bytes.length}\0`).update(bytes);
  const key = hash.digest('hex').slice(0, 12);
  const folder = join(resolveFactoryDir(), 'design', 'copy', key);
  putFiles(folder, copies);

  let found;
  let ids;
  try {
    found = readScreens(folder);
    if (!found) throw new Error("it isn't there");
    if (!found.size) throw new Error('it has no screen');
    ids = (readDesign(folder)?.screens ?? []).map(({ id }) => id);
  } catch (err) {
    throw new Error(`${SCREENS_FILE} can't be read: ${/** @type {Error} */ (err).message}`, {
      cause: err,
    });
  }
  const twice = ids.find((id, at) => ids.indexOf(id) !== at);
  if (twice !== undefined) throw new Error(`${SCREENS_FILE}: two screens have the id "${twice}"`);
  const screens = [...found].map(([id, states]) => ({ id, states }));
  for (const { id, states } of screens) {
    if (!states.length) throw new Error(`${SCREENS_FILE}: ${id} has no state with a page`);
    const missing = states
      .flatMap((s) => s.files)
      .find((file) => !files.has(file) && (pictures || file.endsWith('.html')));
    if (missing) throw new Error(`${missing} is missing, and is ${id}'s in ${SCREENS_FILE}`);
  }
  return { folder: folder.replaceAll('\\', '/'), screens };
}

/**
 * The design at a commit, copied to the factory's folder, which git ignores. Null only when that commit has no design.
 * Throws with the reason when it has one that can't be read.
 * @param {string} commit
 * @returns {DevelopDesign | null}
 */
export function developDesign(commit) {
  if (!git('ls-tree', '--full-tree', commit, '--', `${DESIGN_DIR}/`).length) return null;
  return copyDesign(filesAt(commit, `${DESIGN_DIR}/`), { pictures: true });
}

/**
 * The controls of the design at a commit, or null when it has none. Throws with the reason when they can't be read. They come from
 * the pages themselves, since a copy has other line breaks, and beside the commit's own settings, which say what the product is.
 * @param {string} commit
 */
export function developControls(commit) {
  const files = filesAt(commit, `${DESIGN_DIR}/`, PRODUCT_FILE);
  const folder = mkdtempSync(join(tmpdir(), 'factory-controls-'));
  try {
    for (const [path, bytes] of files) {
      if (path.endsWith('.png')) continue;
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), bytes);
    }
    return readControls(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * The same for the design in this folder, while Define draws it. It may not have its pictures yet.
 * @returns {DevelopDesign | null}
 */
export function designHere() {
  if (!existsSync(DESIGN_DIR)) return null;
  const names = readdirSync(DESIGN_DIR, { withFileTypes: true }).filter((entry) => entry.isFile());
  const files = new Map(
    names.map(({ name }) => [`${DESIGN_DIR}/${name}`, readFileSync(join(DESIGN_DIR, name))]),
  );
  return copyDesign(files, { pictures: false });
}

// @ts-check
// Which screens this cycle draws or changes: those that aren't the same on origin/main (spec/interfaces.md, "Plan and
// approval"). The plan must have each of them in an issue, and the spec PR shows their pictures.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DESIGN_DIR,
  SCREENS_FILE,
  STATES,
  digestOf,
  parseDesign,
  readControls,
  readDesign,
} from './design.mjs';

const MAIN = 'refs/remotes/origin/main';

/** @param {string} root @param {string[]} args @returns {Buffer} what git printed */
function git(root, ...args) {
  const out = spawnSync('git', args, {
    // A page can hold its fonts, which is more than the megabyte that is read otherwise.
    ...{ cwd: root, timeout: 120_000, maxBuffer: Infinity },
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (out.status === 0) return out.stdout;
  const [line] = (out.stderr?.toString() || String(out.error ?? '')).trim().split('\n');
  throw new Error(`origin/main can't be read: ${line}`);
}

/** What screens.json says of how a screen is shown. @param {any} screen @param {unknown} dark */
const shown = ({ states, width, on }, dark) =>
  JSON.stringify([STATES.map((s) => states[s] ?? null), width ?? null, on ?? null, dark === true]);

/** @param {string} root What this clone's origin/main has in the design's folder, and its screens.json. */
function designOnMain(root) {
  const listed = git(root, 'ls-tree', '-r', '-z', '--name-only', MAIN, '--', `${DESIGN_DIR}/`);
  const there = new Set(listed.toString().split('\0'));
  const onMain = (/** @type {string} */ file) => git(root, 'cat-file', 'blob', `${MAIN}:./${file}`);

  /** @type {ReturnType<typeof readDesign>} */
  let before = null;
  if (there.has(SCREENS_FILE))
    try {
      before = parseDesign(onMain(SCREENS_FILE).toString());
    } catch {
      // It says nothing about any screen, so each counts as changed. Only a merge could put it right.
    }
  return { there, onMain, before };
}

/**
 * The screens that this cycle draws or changes, by id, each with what differs, and the titles of those that main has
 * and the design no longer has. Null when there is no design. Throws when that can't be told, also without a
 * connection: a clone's own origin/main can be old, or missing.
 * @param {string} root  the product's folder
 * @returns {{ changed: Map<string, string>, gone: Map<string, string> } | null}
 */
export function changedScreens(root) {
  const design = readDesign(root);
  if (!design) return null;
  git(root, 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/main:${MAIN}`);
  const { there, onMain, before } = designOnMain(root);
  const gone = new Map(
    (before?.screens ?? [])
      .filter(({ id }) => !design.screens.some((screen) => screen.id === id))
      .map(({ id, title }) => [id, String(title ?? id)]),
  );

  const changed = new Map();
  for (const screen of design.screens) {
    const pages = Object.values(screen.states).filter((name) => name !== null);
    const other = pages
      .map((name) => `${DESIGN_DIR}/${name}`)
      .find(
        (page) =>
          !there.has(page) || digestOf(readFileSync(join(root, page))) !== digestOf(onMain(page)),
      );
    const old = before?.screens.find(({ id }) => id === screen.id);
    if (other)
      changed.set(screen.id, `${other} ${there.has(other) ? "isn't the same" : "isn't"} on main`);
    else if (!old || shown(old, before?.dark) !== shown(screen, design.dark))
      changed.set(screen.id, `${SCREENS_FILE} doesn't say the same of it on main`);
  }
  return { changed, gone };
}

/** @param {string} id */
const goneWarning = (id) =>
  `the screen "${id}" is on main, and the design no longer has it. If the spec doesn't say that it goes, put back main's pages, pictures and entry in ${SCREENS_FILE}`;

/**
 * What is wrong with a plan's screens: one that this cycle draws or changes and no issue has, or a design that can't
 * be read. A screen that main has and the design doesn't is a warning, since only the spec says whether it's meant to go.
 * @param {{ screens?: string[] }[]} issues
 * @param {string} root
 * @returns {{ problems: string[], warnings: string[] }}
 */
export function checkScreens(issues, root) {
  const why = (/** @type {unknown} */ err) => /** @type {Error} */ (err).message;
  try {
    // The pages too: each issue's body lists the controls in them.
    if (!readControls(root)) return { problems: [], warnings: allGone(root) };
  } catch (err) {
    const problem = `the design can't be read: ${why(err)}. check-design.mjs lists all that is wrong`;
    return { problems: [problem], warnings: [] };
  }
  const named = new Set(issues.flatMap((issue) => issue.screens ?? []));
  try {
    const { changed = new Map(), gone = new Map() } = changedScreens(root) ?? {};
    return {
      problems: [...changed]
        .filter(([id]) => !named.has(id))
        .map(
          ([id, what]) =>
            `no issue has the screen "${id}", which this cycle draws or changes: ${what}. Put it in the "screens" of the issue that makes it`,
        ),
      warnings: [...gone.keys()].map(goneWarning),
    };
  } catch (err) {
    const problem = `it isn't known which screens this cycle draws or changes: ${why(err)}`;
    return { problems: [problem], warnings: [] };
  }
}

/** The warnings when the whole design is gone. A product that never had one needs no origin. @param {string} root */
function allGone(root) {
  try {
    return (designOnMain(root).before?.screens ?? []).map(({ id }) => goneWarning(id));
  } catch {
    return [];
  }
}

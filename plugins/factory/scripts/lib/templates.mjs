// @ts-check
// Renders the plugin's templates/ folders into a product repo. `{{name}}` placeholders are
// filled from a flat object of values; GitHub Actions expressions (`${{ … }}`) are left alone.
// Rendering fails, writing nothing, if a placeholder has no value or a target file exists.
//
// File names: `_gitignore` becomes `.gitignore`, and a `.tmpl` suffix is dropped (CLAUDE.md is
// stored as CLAUDE.md.tmpl so Claude Code doesn't load it while working on the plugin itself).
// A folder's `_omit` file lists what to leave out of the folders before it, one path per line:
// a file, or a folder ending in `/`.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The plugin's templates folder. */
export const TEMPLATES_DIR = fileURLToPath(new URL('../../templates/', import.meta.url));

/**
 * The folders with Operate's files, for a product's platforms. An extension's come over the ones that every product has.
 * @param {string[]} platforms
 */
export const operateSources = (platforms) =>
  ['operate', ...(platforms.includes('extension') ? ['operate-extension'] : [])].map((name) =>
    join(TEMPLATES_DIR, name),
  );

const PLACEHOLDER = /(?<!\$)\{\{\s*([A-Za-z][\w.]*)\s*\}\}/g;
const LEFTOVER = /(?<!\$)\{\{/;
const BINARY = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.ico',
  '.webp',
  '.woff',
  '.woff2',
  '.ttf',
  '.zip',
  '.pdf',
]);

export class TemplateError extends Error {}

/**
 * @param {string} text
 * @param {Record<string, string>} values
 * @param {string} [where]  for error messages
 */
export function renderText(text, values, where = 'template') {
  /** @type {Set<string>} */
  const missing = new Set();
  const out = text.replace(PLACEHOLDER, (whole, name) => {
    const value = values[name];
    if (typeof value !== 'string') {
      missing.add(name);
      return whole;
    }
    return value;
  });
  if (missing.size) {
    throw new TemplateError(
      `${where}: no value for ${[...missing].map((m) => `{{${m}}}`).join(', ')}`,
    );
  }
  if (LEFTOVER.test(out)) throw new TemplateError(`${where}: a "{{" is left after rendering`);
  return out;
}

/** @param {string} name */
export function targetName(name) {
  if (name === '_gitignore') return '.gitignore';
  return name.endsWith('.tmpl') ? name.slice(0, -5) : name;
}

/**
 * Every file under `dir`, as paths relative to it with forward slashes.
 * @param {string} dir
 * @returns {string[]}
 */
function listFiles(dir) {
  /** @type {string[]} */
  const out = [];
  const walk = (/** @type {string} */ d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(relative(dir, full).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * Takes what `dir`'s _omit file lists out of the plan. A path that matches nothing is an error, so
 * the list can't go stale.
 * @param {string} dir
 * @param {Map<string, Buffer | string>} plan
 */
function omit(dir, plan) {
  const file = join(dir, '_omit');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const path = line.trim();
    if (!path || path.startsWith('#')) continue;
    const found = [...plan.keys()].filter((f) =>
      path.endsWith('/') ? f.startsWith(path) : f === path,
    );
    if (!found.length) throw new TemplateError(`_omit: no template before it has ${path}`);
    for (const f of found) plan.delete(f);
  }
}

/**
 * Plans the files to write from one or more template folders (later folders win), without
 * touching the disk. Fails on a missing value or a file that already exists in `destDir`.
 * @param {string[]} sources  template folders, e.g. [templates/common, templates/web]
 * @param {string} destDir
 * @param {Record<string, string>} values
 * @param {{ overwrite?: boolean }} [options]
 * @returns {Map<string, Buffer | string>}  target path (relative, forward slashes) → contents
 */
export function planRender(sources, destDir, values, { overwrite = false } = {}) {
  /** @type {Map<string, Buffer | string>} */
  const plan = new Map();
  for (const source of sources) {
    if (!existsSync(source)) throw new TemplateError(`no template folder at ${source}`);
    omit(source, plan);
    for (const file of listFiles(source)) {
      if (file === '_omit') continue;
      const parts = file.split('/');
      const target = [...parts.slice(0, -1), targetName(parts[parts.length - 1])].join('/');
      const raw = readFileSync(join(source, file));
      const binary = BINARY.has(extname(file).toLowerCase()) || raw.includes(0);
      plan.set(target, binary ? raw : renderText(raw.toString('utf8'), values, file));
    }
  }
  if (!overwrite) {
    const existing = [...plan.keys()].filter((f) => existsSync(join(destDir, f)));
    if (existing.length) {
      throw new TemplateError(
        `these files already exist in ${destDir}: ${existing.slice(0, 5).join(', ')}`,
      );
    }
  }
  return plan;
}

/**
 * Renders template folders into `destDir`. Returns the files written.
 * @param {string[]} sources
 * @param {string} destDir
 * @param {Record<string, string>} values
 * @param {{ overwrite?: boolean }} [options]
 */
export function renderTemplates(sources, destDir, values, options = {}) {
  const plan = planRender(sources, destDir, values, options);
  for (const [file, contents] of plan) {
    const target = join(destDir, ...file.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  return [...plan.keys()];
}

/** What Operate's files say about releases. Lines break as the text around them does. */
const RELEASES = {
  web: {
    releaseMerging:
      'Merging deploys it through release.yml, which\nsmoke-tests production and rolls back automatically if the smoke check fails.',
    releaseFailed: 'a release failed its smoke check or never deployed',
    releaseFailedShort: 'a release failed its smoke check',
    releaseFollowUp: '`release.yml` smoke-tests it and opens a new issue if it fails',
    releaseReproduce:
      'the smoke check that failed, such as `/healthz` reporting the wrong SHA or a page not\n   loading',
    testOneFile: 'pnpm exec vitest run <test file>',
    releaseBody: 'the body lists which smoke checks failed',
    releaseConfig:
      'A release that never deployed (no smoke check ran) is most often `config-or-env`.',
    releaseSeverity:
      "A release issue is `high` when it\n   says production may be unhealthy, otherwise `medium`: production is back on the previous\n   release, but every release will fail the same way until it's fixed.",
  },
  mobile: {
    releaseMerging:
      "Merging sends it to your testers through\nrelease.yml. A store can't take a build back, so nothing is rolled back if it's bad.",
    releaseFailed: "a release failed, or didn't reach every store",
    releaseFailedShort: "a release didn't reach every store",
    releaseFollowUp: '`release.yml` opens a new issue if it fails',
    releaseReproduce:
      'what made the build fail or the store refuse it, such as\n   a wrong value in the app config',
    testOneFile:
      'pnpm exec vitest run <test file> # in packages/\n   pnpm --dir apps/mobile exec jest <test file, from apps/mobile>',
    releaseBody: 'the body says what each store has',
    releaseConfig:
      'A release that failed before any build, or that a store refused, is most often `config-or-env`.',
    releaseSeverity:
      'A release issue is `high` when it\n   says that a build went to the wrong track, otherwise `medium`. The body says which\n   store has the new build: testers of the others keep the version they have. Nothing was rolled back, so never say that it was.',
  },
};

/**
 * The values every template may use, from the product's details.
 * @param {{ name: string, title?: string, owner: string, description?: string, factoryRepo: string, mobile?: { id: string, stores: string[] } }} product
 * @returns {Record<string, string>}
 */
export function templateValues({ name, title, owner, description, factoryRepo, mobile }) {
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(name)) {
    throw new TemplateError(`product name "${name}" must be lower-case letters, digits and dashes`);
  }
  // Values land in JSON, YAML and Markdown, so keep them to one line without quote characters.
  const clean = (/** @type {string | undefined} */ text) =>
    (text ?? '')
      .replace(/\s+/g, ' ')
      .replace(/["'`\\]/g, '’')
      .trim();
  const display = clean(title) || name.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    name,
    title: display,
    owner,
    repo: `${owner}/${name}`,
    description: clean(description) || `${display}.`,
    factoryRepo,
    ...RELEASES[mobile ? 'mobile' : 'web'],
    ...(mobile && {
      appId: mobile.id,
      appStores: JSON.stringify(mobile.stores),
      // Goes between the quotes of a one-item list, so that the template is valid TypeScript too.
      appPlatforms: mobile.stores.join("', '"),
    }),
  };
}

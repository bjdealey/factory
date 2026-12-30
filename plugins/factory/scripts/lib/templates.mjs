// @ts-check
// Renders the plugin's templates/ folders into a product repo. `{{name}}` placeholders are
// filled from a flat object of values; GitHub Actions expressions (`${{ … }}`) are left alone.
// Rendering fails, writing nothing, if a placeholder has no value or a target file exists.
//
// File names: `_gitignore` becomes `.gitignore`, and a `.tmpl` suffix is dropped (CLAUDE.md is
// stored as CLAUDE.md.tmpl so Claude Code doesn't load it while working on the plugin itself).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The plugin's templates folder. */
export const TEMPLATES_DIR = fileURLToPath(new URL('../../templates/', import.meta.url));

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
    for (const file of listFiles(source)) {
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

/**
 * The values every template may use, from the product's details.
 * @param {{ name: string, title?: string, owner: string, description?: string, factoryRepo: string }} product
 * @returns {Record<string, string>}
 */
export function templateValues({ name, title, owner, description, factoryRepo }) {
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
  };
}

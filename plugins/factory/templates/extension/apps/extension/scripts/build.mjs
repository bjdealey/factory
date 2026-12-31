// @ts-check
// Builds the extension into apps/extension/dist.
//
//   node apps/extension/scripts/build.mjs
//
// What it builds is what manifest.base.json names: `x.js` comes from src/x.ts and `x.css` from src/x.css.
// Every src/*.html is a page, and public/ is copied as it is. What the extension may reach is never in
// that file. It comes from .factory/product.json, which the owner approves, and this script writes it
// into the manifest: the sites, the permissions, the ID's key and the content security policy.
//
// FACTORY_SHA names the commit in dist/build-info.json; without it, git does.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(APP, '..', '..');
const SRC = join(APP, 'src');
const DIST = join(APP, 'dist');

/** @param {string} message @returns {never} */
function stop(message) {
  console.error(`build: ${message}`);
  process.exit(1);
}

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return stop(`${relative(ROOT, file).split(sep).join('/')} can't be read: ${why}`);
  }
}

/** The addresses that the policy lets the worker and the pages contact. @param {string[]} sites */
function origins(sites) {
  const all = sites.flatMap((site) => {
    const origin = site.split('/').slice(0, 3).join('/');
    // To Chrome, a site's *.example.com is example.com too. To the policy it isn't.
    return origin.includes('//*.') ? [origin, origin.replace('//*.', '//')] : [origin];
  });
  return [...new Set(all)];
}

/** The commit this is built from, or '' before the first. */
function commit() {
  if (process.env.FACTORY_SHA) return process.env.FACTORY_SHA;
  const git = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return git.status === 0 ? git.stdout.trim() : '';
}

const base = readJson(join(APP, 'manifest.base.json'));
const access = readJson(join(ROOT, '.factory', 'product.json')).extension;
const { version } = readJson(join(ROOT, 'package.json'));
if (!access?.key || !access.sites?.length || !Array.isArray(access.permissions)) {
  stop('.factory/product.json has no extension with a key, sites and permissions');
}
const written = ['version', 'key', 'permissions', 'host_permissions', 'content_security_policy'];
const own = [
  ...written.filter((field) => field in base),
  ...(base.content_scripts ?? []).flatMap((/** @type {object} */ script) =>
    'matches' in script ? ['content_scripts.matches'] : [],
  ),
];
if (own.length) {
  stop(
    `manifest.base.json has ${own.join(', ')}: .factory/product.json decides that, and package.json the version`,
  );
}

/** Where a file that the manifest names comes from. @param {string} name @param {string} ending */
function source(name, ending) {
  if (!/^[\w-]+\.(js|css)$/.test(name))
    stop(`manifest.base.json names ${name}: use a plain file name`);
  const file = join(SRC, name.replace(/\.\w+$/, ending));
  return existsSync(file)
    ? file
    : stop(`manifest.base.json names ${name}, and src has no file for it`);
}

/** @type {import('vite').InlineConfig} */
const common = {
  configFile: false,
  envFile: false,
  root: SRC,
  publicDir: false,
  logLevel: 'warn',
};
// Readable on purpose: the owner can look at what runs in their browser. The polyfill would fetch.
/** @type {import('vite').BuildOptions} */
const output = {
  outDir: DIST,
  emptyOutDir: false,
  minify: false,
  modulePreload: false,
  target: 'chrome120',
};

/** One script, whole, in one file. @param {string} name @param {'iife' | 'es'} format */
const script = (name, format) =>
  build({
    ...common,
    build: {
      ...output,
      lib: {
        entry: source(name, '.ts'),
        formats: [format],
        name: 'extension',
        fileName: () => name,
      },
    },
  });

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

/**
 * @typedef {object} Script  one of the manifest's content scripts
 * @property {string[]} [js]
 * @property {string[]} [css]
 */
/** @type {Script[]} */
const scripts = base.content_scripts ?? [];
// The browser runs a content script as a classic script, so it can't import.
for (const name of new Set(scripts.flatMap((s) => s.js ?? []))) {
  await script(String(name), 'iife');
}
for (const name of new Set(scripts.flatMap((s) => s.css ?? []))) {
  cpSync(source(String(name), '.css'), join(DIST, String(name)));
}
if (base.background?.service_worker) await script(base.background.service_worker, 'es');
const pages = readdirSync(SRC).filter((file) => file.endsWith('.html'));
if (pages.length) {
  const input = pages.map((page) => join(SRC, page));
  await build({ ...common, base: './', build: { ...output, rollupOptions: { input } } });
}
const publicDir = join(APP, 'public');
if (existsSync(publicDir)) cpSync(publicDir, DIST, { recursive: true });

const { sites, permissions, key } = access;
const manifest = {
  ...base,
  // Chrome refuses a longer one.
  ...(base.description?.length > 132 && { description: `${base.description.slice(0, 131)}…` }),
  // Nothing is released at 0.0.0, and Chrome refuses a version that is all zeros.
  version: version === '0.0.0' ? '0.0.0.1' : version,
  key,
  permissions,
  host_permissions: sites,
  ...(base.content_scripts && {
    content_scripts: scripts.map((s) => ({ matches: sites, ...s })),
  }),
  content_security_policy: {
    extension_pages: [
      "default-src 'self'",
      "script-src 'self'",
      "object-src 'none'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "form-action 'none'",
      `connect-src 'self' ${origins(sites).join(' ')}`,
    ].join('; '),
  },
};
/** @param {string} name @param {unknown} value */
const write = (name, value) =>
  writeFileSync(join(DIST, name), `${JSON.stringify(value, null, 2)}\n`);
write('manifest.json', manifest);
write('build-info.json', { sha: commit(), version });
console.log(`build: ${manifest.name} ${version}, for ${sites.join(', ')}`);

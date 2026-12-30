// @ts-check
// A product's settings, .factory/product.json (spec/interfaces.md, "Product settings"). Everything
// that reads them does it here. The file is committed from 0.12.0; without it a product made
// earlier works as it did, so readers get null.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @typedef {object} Mobile
 * @property {string} id  the app's identifier in both stores, e.g. com.example.player
 * @property {string[]} stores  ios, android or both
 * @property {string} expoProject  Expo's project id; empty until setup
 * @property {string} ascApp  App Store Connect's app id; empty until setup
 */
/**
 * @typedef {object} Product
 * @property {string} name
 * @property {string} owner
 * @property {string} factoryRepo
 * @property {string} [title]
 * @property {string} [description]
 * @property {string[]} [platforms]
 * @property {Mobile} [mobile]
 * @property {string[]} [existing]  an adopted repo's own files, which the factory's checks skip
 */

export const PLATFORMS = ['web', 'api', 'mobile', 'desktop'];
export const PRODUCT_FILE = '.factory/product.json';
const STORES = ['ios', 'android'];
/**
 * Where the factory's files are. In an adopted repo with code of its own, everything else is the owner's, also
 * what they add later: the factory's checks skip it, and it starts no release. An app has no use for what only a
 * site has, so that's the owner's too. Each template's eslint.config.mjs has the same folders,
 * but for .github, where the factory has nothing to lint.
 * @param {boolean} mobile
 */
export const factoryPlaces = (mobile) => ({
  folders: [
    ...['apps', 'packages', 'scripts', ...(mobile ? [] : ['e2e']), 'spec', 'docs', 'tasks'],
    ...['.github', '.claude', '.factory', ...(mobile ? [] : ['.railway'])],
  ],
  // At the root, with those that it shares with the owner.
  files: [
    ...['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'CHANGELOG.md', 'CLAUDE.md'],
    ...['CONSTRAINTS.md', '_config.yml', '.mcp.json', '.gitattributes', '.gitignore'],
    ...['.prettierignore', '.prettierrc.json', 'eslint.config.mjs', 'labels.json', 'tsconfig.json'],
    ...['tsconfig.base.json', 'vitest.config.ts', 'sentry.config.json'],
    ...(mobile ? [] : ['playwright.config.ts']),
  ],
});

/**
 * Whether a file of an adopted repo is the owner's: listed in the settings, or outside the factory's places.
 * @param {string} file @param {string[]} existing @param {boolean} mobile
 */
export function isOwners(file, existing, mobile) {
  if (existing.some((path) => (path.endsWith('/') ? file.startsWith(path) : file === path)))
    return true;
  const { folders, files } = factoryPlaces(mobile);
  const inside = file.includes('/') && folders.includes(file.split('/')[0]);
  return existing.length > 0 && !files.includes(file) && !inside;
}
/** What both stores take: no capitals, hyphens or underscores. */
const APP_ID = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/;

/** Java's own words. An identifier is also the name of the Android app's Java package. */
const RESERVED = new Set(
  (
    'abstract assert boolean break byte case catch char class const continue default do double else ' +
    'enum extends false final finally float for goto if implements import instanceof int interface ' +
    'long native new null package private protected public return short static strictfp super switch ' +
    'synchronized this throw throws transient true try void volatile while'
  ).split(' '),
);

/** Settings that can't be used. The message says which and why. */
export class ProductError extends Error {}

/**
 * Why the factory has no product for these platforms, or null if it does.
 * @param {string[]} platforms
 */
export function platformProblem(platforms) {
  const unknown = platforms.filter((p) => !PLATFORMS.includes(p));
  if (unknown.length) return `unknown platform: ${unknown.join(', ')}`;
  if (new Set(platforms).size < platforms.length) return 'each platform goes in once';
  if (platforms.includes('desktop')) return 'desktop: the factory has no template for it yet';
  if (platforms.includes('mobile') && platforms.length > 1) {
    const others = platforms.filter((p) => p !== 'mobile').join(' and ');
    return `mobile with ${others}: one product is either an app or a site, so make two`;
  }
  if (platforms.includes('api') && !platforms.includes('web'))
    return 'api without web: the factory has no template for an api alone';
  return null;
}

/**
 * A new app's settings, from the owner's answers. Throws ProductError if a store wouldn't take them.
 * @param {string | undefined} id
 * @param {string[]} stores
 * @returns {Mobile}
 */
export function mobileSettings(id, stores) {
  const problem = mobileProblem({ id, stores, expoProject: '', ascApp: '' });
  if (problem) throw new ProductError(problem);
  const inOrder = STORES.filter((s) => stores.includes(s));
  return { id: /** @type {string} */ (id), stores: inOrder, expoProject: '', ascApp: '' };
}

/** @param {any} mobile */
function mobileProblem(mobile) {
  if (!mobile || typeof mobile !== 'object') return 'a mobile product needs its app settings';
  const { id, stores, expoProject, ascApp } = mobile;
  if (typeof id !== 'string' || !APP_ID.test(id))
    return `the app's identifier${id ? ` "${id}"` : ' is missing: it'} must be two or more words of lower-case letters and digits, each starting with a letter, with dots between them, such as com.example.player`;
  const reserved = id.split('.').find((word) => RESERVED.has(word));
  if (reserved)
    return `the app's identifier "${id}" can't have the word "${reserved}": Java keeps it`;
  if (
    !Array.isArray(stores) ||
    !stores.length ||
    new Set(stores).size < stores.length ||
    !stores.every((s) => STORES.includes(s))
  )
    return 'the stores must be ios, android or both, each once';
  if (typeof expoProject !== 'string' || !/^[\w-]*$/.test(expoProject))
    return "expoProject must be Expo's project id, or empty";
  if (typeof ascApp !== 'string' || !/^\d*$/.test(ascApp))
    return "ascApp must be App Store Connect's app id, which is a number, or empty";
  return null;
}

/** A file or folder inside the repo, from its root. @param {unknown} path */
const isRepoPath = (path) =>
  typeof path === 'string' &&
  path !== '' &&
  !/^!|^[A-Za-z]:|[\\*\r\n]/.test(path) &&
  // Only a folder's last part is empty: "icons/".
  !path
    .split('/')
    .some((part, i, all) => ['.', '..'].includes(part) || (!part && !(i && i === all.length - 1)));

/**
 * What is wrong with a settings file's contents, or null.
 * @param {any} product
 */
function problemWith(product) {
  if (!product || typeof product !== 'object' || Array.isArray(product))
    return "it isn't an object";
  for (const field of ['name', 'owner', 'factoryRepo'])
    if (typeof product[field] !== 'string' || !product[field]) return `${field} is missing`;
  for (const field of ['title', 'description'])
    if (product[field] !== undefined && typeof product[field] !== 'string')
      return `${field} must be text`;
  const { platforms, mobile, existing } = product;
  if (platforms !== undefined) {
    if (!Array.isArray(platforms) || !platforms.length) return 'platforms must be a list';
    // Not platformProblem: new-repo.mjs made products before 0.12.0 with whatever it was given.
    const unknown = platforms.filter((p) => !PLATFORMS.includes(p));
    if (unknown.length) return `unknown platform: ${unknown.join(', ')}`;
  }
  if (mobile !== undefined) {
    if (!platforms?.includes('mobile')) return "it has mobile settings, but isn't a mobile product";
    const problem = mobileProblem(mobile);
    if (problem) return problem;
  }
  if (existing !== undefined && !(Array.isArray(existing) && existing.every(isRepoPath)))
    return 'existing must be a list of paths inside the repo';
  return null;
}

/**
 * The settings in a settings file's text. Throws ProductError when they can't be used.
 * @param {string} text
 * @returns {Product}
 */
export function parseProduct(text) {
  let product;
  try {
    product = JSON.parse(text);
  } catch (err) {
    throw new ProductError(`${PRODUCT_FILE} can't be read: ${/** @type {Error} */ (err).message}`);
  }
  const problem = problemWith(product);
  if (problem) throw new ProductError(`${PRODUCT_FILE}: ${problem}`);
  return product;
}

/**
 * The settings of the product in `dir`, or null when it has no settings file. Throws ProductError
 * for a file that can't be used: it's never treated as missing.
 * @param {string} dir
 * @returns {Product | null}
 */
export function readProduct(dir) {
  const file = join(dir, PRODUCT_FILE);
  if (!existsSync(file)) return null;
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new ProductError(`${PRODUCT_FILE} can't be read: ${/** @type {Error} */ (err).message}`);
  }
  return parseProduct(text);
}

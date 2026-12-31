// @ts-check
// A product's settings, .factory/product.json (spec/interfaces.md, "Product settings"). Everything
// that reads them does it here. The file is committed from 0.12.0; without it a product made
// earlier works as it did, so readers get null.
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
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
 * @typedef {object} Extension
 * @property {string} key  the public half of its RSA key, which fixes its ID. It isn't secret
 * @property {string[]} sites  Chrome's match patterns for where it runs and what it may contact
 * @property {string[]} permissions  storage, and what else the owner approved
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
 * @property {Extension} [extension]
 * @property {string[]} [existing]  an adopted repo's own files, which the factory's checks skip
 */

export const PLATFORMS = ['web', 'api', 'mobile', 'extension', 'desktop'];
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
  if (platforms.includes('extension') && platforms.length > 1) {
    const others = platforms.filter((p) => p !== 'extension').join(' and ');
    return `extension with ${others}: an extension is a product of its own, so make two`;
  }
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

/** What an extension may ask the browser for, besides its sites. */
const PERMISSIONS = ['storage', 'alarms', 'notifications'];
/** Why some of the others can't be had: they reach pages that the owner didn't approve. */
const WIDE_PERMISSIONS = ['activeTab', 'contextMenus'];

/**
 * Endings that many owners share, where a `*.` would take in strangers' sites. It isn't the whole public suffix
 * list, so Define explains every `*.` to the owner.
 */
const SHARED_ENDINGS = new Set(
  (
    'co.uk org.uk me.uk ltd.uk plc.uk net.uk ac.uk gov.uk nhs.uk sch.uk police.uk com.au net.au org.au edu.au gov.au id.au ' +
    'co.nz net.nz org.nz govt.nz ac.nz co.za org.za co.in net.in org.in co.jp ne.jp or.jp ac.jp co.kr or.kr com.br net.br org.br ' +
    'com.mx com.ar com.co com.tr com.cn net.cn org.cn com.hk com.tw com.sg com.my co.id co.th com.ph com.vn co.il com.ua com.pl ' +
    'com.es com.pt uk.com us.com eu.com github.io githubusercontent.com gitlab.io pages.dev workers.dev web.app firebaseapp.com ' +
    'appspot.com run.app blogspot.com netlify.app vercel.app herokuapp.com onrender.com fly.dev railway.app azurewebsites.net ' +
    'cloudfront.net amazonaws.com s3.amazonaws.com myshopify.com wordpress.com wixsite.com webflow.io surge.sh ngrok.io glitch.me'
  ).split(' '),
);

/** Why an extension can't have this site, or null. @param {unknown} site */
function siteProblem(site) {
  if (typeof site !== 'string') return 'each site must be text';
  const no = (/** @type {string} */ why) => `the site "${site}" ${why}`;
  const example = 'such as https://www.example.com/*';
  if (/^(?:<all_urls>|(?:https?|\*):\/\/\*(?:\/.*)?)$/.test(site))
    return no('would take in every site');
  if (/^(?:http|\*):\/\//.test(site)) return no('must start with https://');
  const parts = /^https:\/\/([^/]*)(\/.*)?$/s.exec(site);
  if (!parts) return no(`must be a pattern for https pages, ${example}`);
  const [, host, path] = parts;
  if (/:\d*$/.test(host)) return no("can't have a port");
  if (path === undefined) return no(`needs a path, ${example}`);
  if (!/^\/[\w\-.~!$&()*+=:@%/?]*$/.test(path)) return no("has a character that a path can't have");
  const name = host.replace(/^\*\./, '');
  if (name.includes('*'))
    return no('can have a * only at the start of its host, as in *.example.com');
  const label = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
  if (!new RegExp(`^${label}(?:\\.${label})*$`).test(name))
    return no('needs a host of lower-case letters, digits, dots and hyphens');
  if (!name.includes('.')) return no(`needs a host of at least two parts, ${example}`);
  if (!/\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(name))
    return no("needs a name, and can't be an address of numbers");
  if (SHARED_ENDINGS.has(name))
    return no(`would take in sites that aren't one owner's: ${name} is an ending that many share`);
  return null;
}

/** @param {unknown} key */
function isKey(key) {
  if (typeof key !== 'string') return false;
  const der = Buffer.from(key, 'base64');
  try {
    const found = createPublicKey({ key: der, format: 'der', type: 'spki' });
    return (
      found.asymmetricKeyType === 'rsa' &&
      found.asymmetricKeyDetails?.modulusLength === 2048 &&
      found.export({ format: 'der', type: 'spki' }).toString('base64') === key
    );
  } catch {
    return false;
  }
}

/** @param {any} extension */
function extensionProblem(extension) {
  if (!extension || typeof extension !== 'object' || Array.isArray(extension))
    return 'an extension needs its settings: a key, sites and permissions';
  const { key, sites, permissions } = extension;
  if (!Array.isArray(sites) || !sites.length)
    return 'an extension needs at least one site, such as https://www.example.com/*';
  for (const site of sites) {
    const problem = siteProblem(site);
    if (problem) return problem;
  }
  if (new Set(sites).size < sites.length) return 'each site goes in once';
  if (!Array.isArray(permissions) || !permissions.includes('storage'))
    return 'the permissions must be a list with storage in it';
  for (const name of permissions) {
    if (PERMISSIONS.includes(name)) continue;
    const why = WIDE_PERMISSIONS.includes(name)
      ? 'it can see pages outside the approved sites'
      : "it reaches further than the factory's checks do";
    return `an extension can't have the permission "${name}": ${why}. It can have alarms and notifications`;
  }
  if (new Set(permissions).size < permissions.length) return 'each permission goes in once';
  if (!isKey(key)) return 'the key must be a 2048-bit RSA public key';
  return null;
}

/**
 * A new extension's settings, from what the owner approved. Throws ProductError for a site or a permission that
 * reaches too far.
 * @param {string[]} sites @param {string[]} permissions  storage is always there @param {string} key
 * @returns {Extension}
 */
export function extensionSettings(sites, permissions, key) {
  const problem = extensionProblem({
    key,
    sites,
    permissions: ['storage', ...permissions.filter((p) => p !== 'storage')],
  });
  if (problem) throw new ProductError(problem);
  const inOrder = PERMISSIONS.filter((p) => p === 'storage' || permissions.includes(p));
  return { key, sites: [...sites], permissions: inOrder };
}

/**
 * What an extension may reach that it couldn't before. A site is compared as it's written: a wider one is new, and so
 * is one that was made narrower.
 * @param {{ sites: string[], permissions: string[] } | null} before  null when nothing was released
 * @param {{ sites: string[], permissions: string[] }} now
 */
export function addedAccess(before, now) {
  const added = (/** @type {'sites' | 'permissions'} */ kind) =>
    now[kind].filter((one) => !before?.[kind].includes(one));
  return { sites: added('sites'), permissions: added('permissions') };
}

/** The public half of a new key. The other half is never written, or returned: nothing needs it. */
export function newExtensionKey() {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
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
  const { platforms, mobile, extension, existing } = product;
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
  if (extension !== undefined && !platforms?.includes('extension'))
    return "it has an extension's settings, but isn't an extension";
  if (platforms?.includes('extension')) {
    const problem = platformProblem(platforms) ?? extensionProblem(extension);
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

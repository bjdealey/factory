// @ts-check
// Whether a built extension is what the owner approved, and can work.
//
//   node apps/extension/scripts/check-package.mjs <folder> [--sha <commit>]
//
// Prints {"ok", "problems": [{"rule", "detail"}]}. Exit 0: nothing is wrong. 1: something is, or a file can't be
// read. 2: bad usage. It compares the folder with .factory/product.json and package.json, and shares no code with
// build.mjs, so that a mistake there shows here. ci, Verify and the release run it. Don't edit it.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const USAGE = 'usage: node apps/extension/scripts/check-package.mjs <folder> [--sha <commit>]';

/** The fields that a manifest may have, and those inside them. Any other needs a change to the factory. */
const FIELDS = {
  '': [
    ...['manifest_version', 'name', 'description', 'version', 'key', 'icons'],
    ...['minimum_chrome_version', 'permissions', 'host_permissions', 'content_security_policy'],
    ...['background', 'options_ui', 'action', 'content_scripts'],
  ],
  content_security_policy: ['extension_pages'],
  background: ['service_worker', 'type'],
  options_ui: ['page', 'open_in_tab'],
  action: ['default_title', 'default_icon', 'default_popup'],
  content_scripts: ['matches', 'js', 'css', 'run_at'],
};
const REMOTE = String.raw`\s*["'\x60]\s*(?:https?:)?\/\/`;
const REMOTE_CODE = [
  new RegExp(String.raw`<script\b[^>]*\bsrc\s*=\s*["']?\s*(?:https?:)?\/\/`, 'i'),
  new RegExp(String.raw`\b(?:from|import)${REMOTE}`),
  new RegExp(String.raw`\b(?:import|importScripts)\s*\([^)]*?${REMOTE}`),
  /\beval\s*\(/,
  /\bnew\s+Function\s*\(/,
];
const NETWORK =
  /\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|WebTransport)\b|\bimport\s*\(/g;

/** @type {Array<{ rule: string, detail: string }>} */
const problems = [];
/** @param {string} rule @param {string} detail */
const problem = (rule, detail) => problems.push({ rule, detail });
const show = (/** @type {unknown} */ value) => JSON.stringify(value) ?? 'nothing';
const isObject = (/** @type {unknown} */ value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A JSON object in a file, or null with a problem. @param {string} file @param {string} name @returns {any} */
function read(file, name) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (isObject(value)) return value;
    problem('manifest', `${name} isn't an object`);
  } catch (error) {
    problem('manifest', `${name} can't be read: ${error instanceof Error ? error.message : error}`);
  }
  return null;
}

/** Every file in the folder, with forward slashes. @param {string} folder */
function filesIn(folder) {
  try {
    return readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'));
  } catch (error) {
    problem(
      'manifest',
      `${folder} can't be read: ${error instanceof Error ? error.message : error}`,
    );
    return null;
  }
}

/** @param {unknown} found @param {string[]} approved */
function sameList(found, approved) {
  const sorted = (/** @type {string[]} */ list) => JSON.stringify([...list].sort());
  return Array.isArray(found) && found.every((x) => typeof x === 'string')
    ? sorted(found) === sorted(approved)
    : false;
}

/** Names each field that isn't in FIELDS. @param {any} manifest */
function checkFields(manifest) {
  for (const [parent, allowed] of Object.entries(FIELDS)) {
    const value = parent ? manifest[parent] : manifest;
    if (value === undefined) continue;
    const list = parent === 'content_scripts';
    if (list ? !Array.isArray(value) || !value.every(isObject) : !isObject(value)) {
      problem('manifest', `${parent} must be ${list ? 'a list of objects' : 'an object'}`);
      continue;
    }
    for (const part of list ? value : [value])
      for (const field of Object.keys(part))
        if (!allowed.includes(field))
          problem('manifest', `${parent ? `${parent}.` : ''}${field} isn't allowed`);
  }
  if (manifest.manifest_version !== 3) problem('manifest', 'manifest_version must be 3');
  if (typeof manifest.name !== 'string' || !manifest.name) problem('manifest', 'name is missing');
  if (!manifest.background?.service_worker)
    problem('manifest', 'background.service_worker is missing');
}

/** The policy, exactly. @param {string[]} sites */
function policyFor(sites) {
  /** @type {Set<string>} */
  const hosts = new Set();
  for (const site of sites) {
    const host = /^https:\/\/([^/]+)\//.exec(site)?.[1] ?? '';
    hosts.add(`https://${host}`);
    if (host.startsWith('*.')) hosts.add(`https://${host.slice(2)}`);
  }
  return (
    `default-src 'self'; script-src 'self'; object-src 'none'; style-src 'self' 'unsafe-inline'; ` +
    `img-src 'self' data:; form-action 'none'; connect-src 'self' ${[...hosts].join(' ')}`
  );
}

/** What the owner approved, against the manifest. @param {any} manifest @param {any} approved @param {any} root */
function checkAccess(manifest, approved, root) {
  const { sites, permissions, key } = approved;
  const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
  /** @type {[string, unknown][]} */
  const lists = [
    ['host_permissions', manifest.host_permissions],
    ...scripts.map((/** @type {any} */ s) => ['content_scripts.matches', s?.matches]),
  ];
  for (const [field, found] of lists)
    if (!sameList(found, sites))
      problem('sites', `${field} has ${show(found)}, and the owner approved ${show(sites)}`);
  if (!sameList(manifest.permissions, permissions))
    problem(
      'permissions',
      `permissions has ${show(manifest.permissions)}, and the owner approved ${show(permissions)}`,
    );
  if (manifest.key !== key) problem('key', "the key isn't the one in .factory/product.json");
  // Chrome refuses a version that is all zeros.
  const version = root.version === '0.0.0' ? '0.0.0.1' : root.version;
  if (typeof version !== 'string' || manifest.version !== version)
    problem('version', `the version is ${show(manifest.version)}, not ${show(version)}`);
  const policy = manifest.content_security_policy?.extension_pages;
  if (policy !== policyFor(sites))
    problem('policy', `the policy is ${show(policy)}, not ${show(policyFor(sites))}`);
}

/** Each file that the manifest names. @param {any} manifest @returns {unknown[]} */
function namedFiles(manifest) {
  const { icons, action, background, options_ui: options } = manifest;
  const icon = action?.default_icon;
  const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
  return [
    ...Object.values(isObject(icons) ? icons : {}),
    ...(isObject(icon) ? Object.values(icon) : [icon]),
    ...[action?.default_popup, background?.service_worker, options?.page],
    ...scripts.flatMap((/** @type {any} */ s) => [s?.js ?? [], s?.css ?? []].flat()),
  ].filter((name) => name !== undefined);
}

/** @param {string} text @param {number} index */
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** What is in the files. @param {string} folder @param {string[]} files @param {any} manifest */
function checkFiles(folder, files, manifest) {
  for (const name of namedFiles(manifest))
    if (typeof name !== 'string' || !files.includes(name.replace(/^\//, '')))
      problem('missing-file', `the manifest names ${show(name)}, which isn't there`);
  if (!files.includes('build-info.json')) problem('missing-file', "build-info.json isn't there");

  const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
  const inPage = new Set(scripts.flatMap((/** @type {any} */ s) => s?.js ?? []));
  for (const file of files) {
    if (file.endsWith('.map')) problem('source-map', `${file} is a source map`);
    if (!/\.(?:[cm]?js|html?|css|svg)$/i.test(file)) continue;
    const text = readFileSync(join(folder, file), 'utf8');
    if (/[#@]\s*sourceMappingURL=/.test(text)) problem('source-map', `${file} names a source map`);
    if (/\.html?$/i.test(file))
      for (const [, address] of text.matchAll(
        /<(?:script|link|img)\b[^>]*?\s(?:src|href)\s*=\s*["']([^"']+)["']/gi,
      )) {
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(address)) continue;
        const path = address.split(/[?#]/)[0];
        const target = path.startsWith('/')
          ? path.slice(1)
          : posix.normalize(posix.join(posix.dirname(file), path));
        if (!files.includes(target))
          problem('missing-file', `${file} needs ${address}, which isn't there`);
      }
    for (const pattern of REMOTE_CODE) {
      const found = pattern.exec(text);
      if (found)
        problem(
          'remote-code',
          `${file}:${lineOf(text, found.index)} runs code that isn't in the extension: ${found[0].trim()}`,
        );
    }
    if (inPage.has(file) || inPage.has(`/${file}`))
      for (const name of new Set([...text.matchAll(NETWORK)].map((m) => m[0]))) {
        const line = lineOf(
          text,
          text.search(new RegExp(String.raw`\b${name.replace('(', '\\(')}`)),
        );
        problem(
          'page-network',
          `${file}:${line} has ${name} (a comment or a text counts too). Only the worker contacts a site: ask it with a message`,
        );
      }
  }
}

/** @param {string[]} argv */
function main(argv) {
  let options;
  try {
    options = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { sha: { type: 'string' } },
    });
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : error}\n${USAGE}`);
    return 2;
  }
  const { positionals, values } = options;
  if (
    positionals.length !== 1 ||
    (values.sha !== undefined && !/^[0-9a-f]{40}$/.test(values.sha))
  ) {
    console.error(USAGE);
    return 2;
  }
  const [folder] = positionals;
  const files = filesIn(folder);
  const manifest = files && read(join(folder, 'manifest.json'), 'manifest.json');
  const approved = read(join(ROOT, '.factory', 'product.json'), '.factory/product.json')?.extension;
  const root = read(join(ROOT, 'package.json'), 'package.json');
  const usable =
    typeof approved?.key === 'string' &&
    [approved.sites, approved.permissions].every(
      (list) => Array.isArray(list) && list.length && list.every((x) => typeof x === 'string'),
    );
  if (!usable) problem('manifest', '.factory/product.json has no sites, permissions and key');
  if (manifest) {
    checkFields(manifest);
    if (usable && root) checkAccess(manifest, approved, root);
    checkFiles(folder, files, manifest);
    if (values.sha !== undefined && files.includes('build-info.json')) {
      const info = read(join(folder, 'build-info.json'), 'build-info.json');
      if (info?.sha !== values.sha)
        problem('sha', `it was built from ${show(info?.sha)}, not ${values.sha}`);
    }
  }
  console.log(JSON.stringify({ ok: !problems.length, problems }, null, 2));
  return problems.length ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));

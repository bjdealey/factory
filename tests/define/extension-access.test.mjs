// @ts-check
// Cycle 4, R2.5: the list of sites and permissions that starts an extension's spec PR. It runs on real git repos, with
// a bare one as `origin`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  addedAccess,
  extensionSettings,
  newExtensionKey,
} from '../../plugins/factory/scripts/lib/product.mjs';

const BIN = fileURLToPath(
  new URL('../../plugins/factory/scripts/extension-access.mjs', import.meta.url),
);
const KEY = newExtensionKey();
const ONE = 'https://www.example.com/*';
const TWO = 'https://shop.example.org/cars/*';
const root = mkdtempSync(join(tmpdir(), 'factory-access-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

let count = 0;
let dir = '';
/** @param {string} cwd @param {string[]} args */
function gitIn(cwd, ...args) {
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];
  const out = spawnSync('git', [...who, ...args], { cwd, encoding: 'utf8' });
  assert.equal(out.status, 0, `git ${args.join(' ')}: ${out.stderr}`);
  return out.stdout.trim();
}
const git = (/** @type {string[]} */ ...args) => gitIn(dir, ...args);
const file = () => join(dir, '.factory', 'product.json');
const base = { name: 'page-helper', owner: 'someone', factoryRepo: 'someone/factory' };

/** @param {string} text */
function commit(text) {
  writeFileSync(file(), text);
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  git('push', '-q', '-f', 'origin', 'HEAD:refs/heads/factory/spec');
}
/** @param {string[]} sites @param {string[]} [permissions] @param {string} [key] */
const settings = (sites, permissions = [], key = KEY) =>
  JSON.stringify({
    ...{ ...base, platforms: ['extension'] },
    extension: extensionSettings(sites, permissions, key),
  });
/** Releases the commit checked out, as release.yml does: on main, with a tag. @param {string} tag */
function release(tag) {
  git('push', '-q', 'origin', 'HEAD:main');
  git('tag', tag);
  git('push', '-q', 'origin', tag);
  git('tag', '-d', tag);
}
/** @param {string} cwd @param {string[]} args */
function run(cwd = dir, ...args) {
  const out = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });
  return { code: out.status, out: out.stdout, err: out.stderr };
}
/** The marked lines. @param {string} text */
const marked = (text) => [...text.matchAll(/^- `(.+)` \*\*\(new\)\*\*$/gm)].map((m) => m[1]);
/** @param {RegExp} why */
function refuses(why, cwd = dir) {
  const { code, out, err } = run(cwd);
  assert.deepEqual([code, out], [1, ''], err);
  assert.match(err, why);
}

beforeEach(() => {
  count += 1;
  dir = join(root, `product-${count}`);
  mkdirSync(join(dir, '.factory'), { recursive: true });
  gitIn(root, 'init', '-q', '--bare', '-b', 'main', `origin-${count}.git`);
  git('init', '-q', '-b', 'factory/spec');
  git('remote', 'add', 'origin', pathToFileURL(join(root, `origin-${count}.git`)).href);
});

describe('addedAccess', () => {
  it('gives what is new, all of it before the first release, and a wider or narrower site too', () => {
    const now = { sites: [ONE, TWO], permissions: ['storage', 'alarms'] };
    assert.deepEqual(addedAccess(null, now), now);
    assert.deepEqual(addedAccess(now, now), { sites: [], permissions: [] });
    assert.deepEqual(addedAccess({ sites: [ONE], permissions: ['storage'] }, now), {
      ...{ sites: [TWO], permissions: ['alarms'] },
    });
    const wide = { sites: ['https://*.example.com/*'], permissions: [] };
    assert.deepEqual(addedAccess({ sites: [ONE], permissions: [] }, wide).sites, wide.sites);
  });
});

describe('extension-access.mjs', () => {
  it('marks everything before the first release, and says what no check proves', () => {
    commit(settings([ONE, 'https://*.example.org/*'], ['alarms']));
    const { code, out, err } = run();
    assert.equal(code, 0, err);
    assert.match(out, /^## What the extension can reach\n\nMerging this PR approves all of this\./);
    assert.match(out, /No version of the extension was released yet, so all of it is new/);
    assert.deepEqual(marked(out), [ONE, 'https://*.example.org/*', 'storage', 'alarms']);
    assert.match(out, /its service worker can read the whole host, as the user who is signed in/);
    assert.match(out, /A `\*\.` takes in the host itself and every host under it/);
    assert.match(out, /No policy of the browser binds the script that runs on a page/);
    assert.match(
      out,
      /an element or a link .* on a path that no flow takes, is left to the review/,
    );
  });

  it('marks what was added since the newest release, by version and not by name or date', () => {
    commit(settings([ONE, TWO], ['alarms', 'notifications']));
    release('v0.10.0');
    commit(settings([ONE], ['alarms']));
    release('v0.9.1');
    git('tag', 'v9.0.0-rc.1');
    git('push', '-q', 'origin', 'v9.0.0-rc.1');
    commit(settings([ONE, 'https://*.example.org/*'], ['alarms']));
    // A tag of this clone that GitHub doesn't have.
    git('tag', 'v3.0.0');
    const { code, out, err } = run();
    assert.equal(code, 0, err);
    assert.deepEqual(marked(out), ['https://*.example.org/*']);
    assert.match(out, /isn't in v0\.10\.0, the last release/);
    for (const old of [ONE, 'storage', 'alarms'])
      assert.ok(out.includes(`\n- \`${old}\`\n`), `${old} is listed, unmarked`);
    for (const gone of [TWO, 'notifications'])
      assert.ok(out.includes(`\n- no longer \`${gone}\`\n`));
  });

  it('says when nothing is new', () => {
    commit(settings([ONE]));
    release('v0.1.0');
    const { out } = run();
    assert.match(out, /Nothing is new since v0\.1\.0/);
    assert.deepEqual(marked(out), []);
    assert.doesNotMatch(out, /`\*\.`/);
  });

  it('works in a shallow clone, and from a folder inside the repo', () => {
    commit(settings([ONE]));
    release('v0.1.0');
    commit(settings([ONE, TWO]));
    const clone = join(root, `clone-${count}`);
    const url = pathToFileURL(join(root, `origin-${count}.git`)).href;
    gitIn(root, 'clone', '-q', '--depth', '1', '--branch', 'factory/spec', url, clone);
    mkdirSync(join(clone, 'spec'));
    const { code, out, err } = run(join(clone, 'spec'));
    assert.equal(code, 0, err);
    assert.deepEqual(marked(out), [TWO]);
  });

  it('counts a release without an extension as none', () => {
    commit(JSON.stringify({ ...base, platforms: ['web'] }));
    release('v0.1.0');
    commit(settings([ONE]));
    assert.deepEqual(marked(run().out), [ONE, 'storage']);
  });

  it('prints no list when the settings of either can’t be read', () => {
    commit('{');
    refuses(/product\.json can't be read/);
    release('v0.1.0');
    commit(settings([ONE]));
    refuses(/v0\.1\.0's settings can't be read/);
    commit(JSON.stringify({ ...base, extension: { sites: 'all', permissions: [] } }));
    release('v0.2.0');
    commit(settings([ONE]));
    refuses(/v0\.2\.0's settings can't be read/);
    git('remote', 'set-url', 'origin', pathToFileURL(join(root, 'nowhere.git')).href);
    refuses(/the releases can't be read/);
    git('remote', 'remove', 'origin');
    refuses(/the releases can't be read/);
  });

  it('refuses what new-repo.mjs refuses, another key, and changes that aren’t committed', () => {
    commit(settings([ONE]));
    release('v0.1.0');
    for (const [site, why] of [
      ['https://*.co.uk/*', /an ending that many share/],
      ['<all_urls>', /would take in every site/],
      ['http://www.example.com/*', /must start with https/],
    ]) {
      commit(settings([ONE]).replace(ONE, String(site)));
      refuses(/** @type {RegExp} */ (why));
    }
    commit(settings([ONE]).replace('"storage"', '"storage","tabs"'));
    refuses(/can't have the permission "tabs"/);
    commit(settings([ONE], [], newExtensionKey()));
    refuses(/the key in \.factory\/product\.json isn't v0\.1\.0's/);
    commit(settings([ONE]));
    writeFileSync(file(), settings([ONE, TWO]));
    refuses(/aren't committed/);
    commit(JSON.stringify({ ...base, platforms: ['web'] }));
    refuses(/isn't an extension/);
  });

  it('takes no tag that isn’t on main: whoever can push can make one', () => {
    commit(settings([ONE]));
    release('v0.1.0');
    commit(settings([ONE, TWO]));
    git('tag', 'v0.2.0');
    git('push', '-q', 'origin', 'v0.2.0');
    refuses(/v0\.2\.0 isn't on main, so it doesn't show what the owner approved/);
  });

  it('lists only what the branch has on GitHub, never an older or a newer checkout', () => {
    commit(settings([ONE]));
    release('v0.1.0');
    const clone = join(root, `other-${count}`);
    const url = pathToFileURL(join(root, `origin-${count}.git`)).href;
    gitIn(root, 'clone', '-q', '--branch', 'factory/spec', url, clone);
    // Another session, or the owner on GitHub, adds a site to the PR.
    commit(settings([ONE, TWO]));
    refuses(/factory\/spec on GitHub isn't at the commit checked out here/, clone);
    gitIn(clone, 'pull', '-q');
    assert.deepEqual(marked(run(clone).out), [TWO]);
    git('commit', '-q', '--allow-empty', '-m', 'not pushed');
    refuses(/isn't at the commit checked out here/);
    gitIn(clone, 'switch', '-q', 'main');
    refuses(/main is checked out/, clone);
    gitIn(clone, 'switch', '-q', '--detach');
    refuses(/no branch is checked out/, clone);
    git('switch', '-q', '-c', 'mine');
    refuses(/mine on GitHub isn't at/);
  });

  it('takes no arguments', () => {
    assert.equal(run(dir, '--quiet').code, 2);
  });
});

describe('Define, for an extension', () => {
  const read = (/** @type {string} */ name) =>
    readFileSync(
      new URL(`../../plugins/factory/skills/start/references/${name}`, import.meta.url),
      'utf8',
    ).replace(/\s+/g, ' ');

  it('starts the body with the lines, and prints them again after a change', () => {
    const text = read('pr-body.md');
    assert.match(text, /above "Merging this PR is Gate 1"/);
    assert.match(text, /scripts\/extension-access\.mjs" ```/);
    assert.match(text, /the first spec PR and every later one/);
    assert.match(text, /on `<branch>`, once everything is committed \*\*and pushed\*\*/);
    assert.match(text, /Never write or mend that list by hand/);
    assert.match(text, /On exit 1 it printed no list/);
    assert.match(text, /When a comment changes the sites or the permissions\*\*, .* run it again/);
    assert.match(text, /A web or mobile product's body has no such part/);
  });

  it('changes sites and permissions only on the spec branch, and never the key', () => {
    const text = read('feature.md');
    assert.match(
      text,
      /On `<branch>`, change only `extension\.sites` and `extension\.permissions`/,
    );
    assert.match(text, /Never change `extension\.key`/);
    assert.match(text, /it refuses what `new-repo\.mjs` refuses, and a changed key/);
  });
});

// @ts-check
// The product's settings file: what is read, what is refused, and that a broken one is never
// taken for a missing one.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  factoryPlaces,
  ProductError,
  extensionSettings,
  isOwners,
  mobileSettings,
  newExtensionKey,
  platformProblem,
  readProduct,
} from '../../plugins/factory/scripts/lib/product.mjs';

const dir = mkdtempSync(join(tmpdir(), 'factory-product-'));
after(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, '.factory'));

const MOBILE = { id: 'com.example.player', stores: ['ios'], expoProject: '', ascApp: '' };
const WEB = { name: 'demo', owner: 'acme', factoryRepo: 'acme/factory', platforms: ['web', 'api'] };
const APP = { ...WEB, platforms: ['mobile'], mobile: MOBILE };

const KEY = newExtensionKey();
const EXTENSION = { key: KEY, sites: ['https://www.example.com/*'], permissions: ['storage'] };
const HELPER = { ...WEB, platforms: ['extension'], extension: EXTENSION };

/** @param {unknown} contents */
function read(contents) {
  const text = typeof contents === 'string' ? contents : JSON.stringify(contents);
  writeFileSync(join(dir, '.factory', 'product.json'), text);
  return readProduct(dir);
}

describe('readProduct', () => {
  it('gives null only when there is no file', () => {
    assert.equal(readProduct(join(dir, 'nowhere')), null);
    for (const text of ['', '{', 'null', '[]', '"x"'])
      assert.throws(() => read(text), ProductError, text);
  });

  it('reads a product, an app and an adopted repo', () => {
    assert.deepEqual(read(WEB), WEB);
    assert.deepEqual(read(APP), APP);
    assert.deepEqual(read(HELPER), HELPER);
    const mobile = { ...MOBILE, expoProject: '1b2c-3d', ascApp: '123456789' };
    assert.deepEqual(read({ ...APP, mobile })?.mobile, mobile);
    const existing = ['index.html', 'docs/notes.md', 'icons/', 'a..b.js'];
    assert.deepEqual(read({ ...APP, existing })?.existing, existing);
  });

  it('reads what 0.11.3 wrote, for any platforms it let through', () => {
    const old = { ...WEB, title: 'Demo', description: 'Demo.', visibility: 'public' };
    assert.deepEqual(read(old), old);
    assert.deepEqual(read({ ...old, platforms: ['web', 'mobile'] })?.platforms, ['web', 'mobile']);
  });

  for (const [name, product, why] of /** @type {[string, object, RegExp][]} */ ([
    ['no name', { ...WEB, name: undefined }, /name is missing/],
    ['no owner', { ...WEB, owner: 5 }, /owner is missing/],
    ['a title that is no text', { ...WEB, title: {} }, /title must be text/],
    ['an unknown platform', { ...WEB, platforms: ['tv'] }, /unknown platform: tv/],
    ['no platforms', { ...WEB, platforms: [] }, /platforms must be a list/],
    ['app settings on a site', { ...WEB, mobile: MOBILE }, /isn't a mobile product/],
    ['empty app settings', { ...APP, mobile: null }, /needs its app settings/],
    ['a bad identifier', { ...APP, mobile: { ...MOBILE, id: 'player' } }, /identifier "player"/],
    ['a store twice', { ...APP, mobile: { ...MOBILE, stores: ['ios', 'ios'] } }, /each once/],
    ['no stores', { ...APP, mobile: { ...MOBILE, stores: [] } }, /stores must be/],
    ['an unsafe Expo id', { ...APP, mobile: { ...MOBILE, expoProject: "x'" } }, /expoProject/],
    ['an App Store id with text', { ...APP, mobile: { ...MOBILE, ascApp: 'x1' } }, /ascApp/],
    ["an extension's settings on a site", { ...WEB, extension: EXTENSION }, /isn't an extension/],
    ['an extension without settings', { ...HELPER, extension: undefined }, /needs its settings/],
    [
      'an extension that is a site too',
      { ...HELPER, platforms: ['web', 'extension'] },
      /^.*extension with web: /,
    ],
    [
      'a site added by hand',
      { ...HELPER, extension: { ...EXTENSION, sites: ['https://*/*'] } },
      /the site "https:\/\/\*\/\*"/,
    ],
    [
      'a permission added by hand',
      { ...HELPER, extension: { ...EXTENSION, permissions: ['storage', 'tabs'] } },
      /permission "tabs"/,
    ],
    [
      'an extension without storage',
      { ...HELPER, extension: { ...EXTENSION, permissions: ['alarms'] } },
      /with storage in it/,
    ],
    ['a path outside the repo', { ...APP, existing: ['a/../../b'] }, /existing must be/],
    ['an absolute path', { ...APP, existing: ['/etc'] }, /existing must be/],
    ['a Windows path', { ...APP, existing: ['C:/x'] }, /existing must be/],
    ['a pattern for a path', { ...APP, existing: ['**'] }, /existing must be/],
    ['a path taken back', { ...APP, existing: ['!a.js'] }, /existing must be/],
    ['the whole repo', { ...APP, existing: ['./'] }, /existing must be/],
    ['an empty folder name', { ...APP, existing: ['a//b'] }, /existing must be/],
    ['existing that is no list', { ...APP, existing: 'index.html' }, /existing must be/],
  ])) {
    it(`refuses ${name}`, () => {
      assert.throws(
        () => read(product),
        (err) => err instanceof ProductError && why.test(err.message),
      );
    });
  }
});

describe('mobileSettings', () => {
  it('takes an identifier that both stores take, and puts the stores in one order', () => {
    assert.deepEqual(mobileSettings('com.example.player2', ['android', 'ios']), {
      ...MOBILE,
      id: 'com.example.player2',
      stores: ['ios', 'android'],
    });
    assert.equal(mobileSettings('app.x', ['ios']).id, 'app.x');
  });

  it('refuses one that a store would not', () => {
    for (const id of [
      undefined,
      '',
      'player',
      'com.example.',
      '.com.example',
      'com..player',
      'com.example.2go',
      'com.example.my-app',
      'com.example.my_app',
      'com.Example.app',
      'com.example.app\n',
      "com.example.a'b",
      'com.example.new',
      'int.example',
    ])
      assert.throws(() => mobileSettings(id, ['ios']), ProductError, String(id));
  });
});

describe('extensionSettings', () => {
  it('always has storage, and puts the permissions in one order', () => {
    const sites = [
      ...['https://www.example.com/*', 'https://*.example.co.uk/cars/*', 'https://me.github.io/*'],
      ...['https://xn--bcher-kva.example/', 'https://example.xn--p1ai/*'],
    ];
    assert.deepEqual(extensionSettings(sites, ['notifications', 'alarms', 'storage'], KEY), {
      ...{ key: KEY, sites, permissions: ['storage', 'alarms', 'notifications'] },
    });
    assert.deepEqual(extensionSettings([sites[0]], [], KEY).permissions, ['storage']);
  });

  it('refuses a site that reaches too far, or that is no pattern, with why', () => {
    for (const [site, why] of /** @type {[string, RegExp][]} */ ([
      ['http://www.example.com/*', /must start with https/],
      ['*://www.example.com/*', /must start with https/],
      ['<all_urls>', /must be a pattern/],
      ['file:///*', /must be a pattern/],
      ['www.example.com', /must be a pattern/],
      ['https://www.example.com:8443/*', /can't have a port/],
      ['https://www.example.com', /needs a path/],
      ['https://*/*', /only at the start|at least two parts/],
      ['https://www.*.com/*', /only at the start/],
      ['https://*example.com/*', /only at the start/],
      ['https://localhost/*', /at least two parts/],
      ['https://*.com/*', /at least two parts/],
      ['https://127.0.0.1/*', /can't be an address of numbers/],
      ['https://*.co.uk/*', /co\.uk is an ending that many share/],
      ['https://co.uk/*', /co\.uk is an ending that many share/],
      ['https://*.github.io/*', /github\.io is an ending/],
      ['https://*.web.app/*', /web\.app is an ending/],
      ['https://user@example.com/*', /needs a host of/],
      ['https://WWW.example.com/*', /needs a host of/],
      ['https://example.com./*', /needs a host of/],
      ['https://-a.example.com/*', /needs a host of/],
      ['https://example.com/a b', /a character that a path can't have/],
      ["https://example.com/'; x", /a character that a path can't have/],
      ['https://example.com/*\n', /a character that a path can't have/],
    ]))
      assert.throws(
        () => extensionSettings([site], [], KEY),
        (err) => err instanceof ProductError && why.test(err.message) && err.message.includes(site),
        site,
      );
    assert.throws(() => extensionSettings([], [], KEY), /at least one site/);
    const twice = [EXTENSION.sites[0], EXTENSION.sites[0]];
    assert.throws(() => extensionSettings(twice, [], KEY), /each site goes in once/);
  });

  it('refuses every other permission, by name', () => {
    for (const name of [
      ...['activeTab', 'contextMenus', 'tabs', 'cookies', 'webRequest', 'scripting', 'history'],
      ...[
        'declarativeNetRequest',
        'downloads',
        'nativeMessaging',
        'https://www.example.com/*',
        'x',
      ],
    ])
      assert.throws(
        () => extensionSettings(EXTENSION.sites, [name], KEY),
        (err) => err instanceof ProductError && err.message.includes(`"${name}"`),
        name,
      );
  });

  it('refuses a key of another kind, a private one, and one with more after it', () => {
    /** @param {any} key */
    const spki = (key) => key.export({ format: 'der', type: 'spki' }).toString('base64');
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const secret = pair.privateKey.export({ format: 'der', type: 'pkcs8' });
    for (const key of [
      ...['', 'x', undefined, `${KEY}\n`, secret.toString('base64')],
      Buffer.concat([Buffer.from(KEY, 'base64'), secret]).toString('base64'),
      spki(generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey),
      spki(generateKeyPairSync('ed25519').publicKey),
    ])
      assert.throws(
        () => read({ ...HELPER, extension: { ...EXTENSION, key } }),
        /the key must be a 2048-bit RSA public key/,
      );
    assert.notEqual(newExtensionKey(), newExtensionKey());
  });
});

describe('platformProblem', () => {
  it('takes only what has a template', () => {
    for (const ok of [['web'], ['web', 'api'], ['api', 'web'], ['mobile'], ['extension']])
      assert.equal(platformProblem(ok), null, ok.join());
    for (const bad of [
      ['desktop'],
      ['api'],
      ['mobile', 'web'],
      ['tv'],
      ['web', 'web'],
      ['extension', 'mobile'],
    ])
      assert.equal(typeof platformProblem(bad), 'string', bad.join());
  });
});

describe("the factory's places in an adopted repo", () => {
  const templates = fileURLToPath(new URL('../../plugins/factory/templates/', import.meta.url));

  it('has every folder and file that the templates put at the root', () => {
    for (const mobile of [false, true]) {
      const places = factoryPlaces(mobile);
      const sources = [mobile ? 'mobile' : 'web', 'common', 'operate'].map((name) =>
        join(templates, name),
      );
      const omit = mobile ? readFileSync(join(templates, 'mobile', '_omit'), 'utf8') : '';
      const gone = omit.split('\n').map((line) => line.replace(/\/$/, ''));
      for (const entry of sources.flatMap((dir) => readdirSync(dir, { withFileTypes: true }))) {
        const name = entry.name.replace(/^_gitignore$/, '.gitignore').replace(/\.tmpl$/, '');
        if (['README.md', '_omit', ...gone].includes(name)) continue;
        assert.ok((entry.isDirectory() ? places.folders : places.files).includes(name), name);
      }
    }
  });

  it("is the list that eslint.config.mjs has, and says what is the owner's", () => {
    for (const template of ['common', 'mobile']) {
      const text = readFileSync(join(templates, template, 'eslint.config.mjs'), 'utf8');
      const list = /const checked = \[(.*?)\];/s.exec(text)?.[1] ?? '';
      const names = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
      const { folders, files } = factoryPlaces(template === 'mobile');
      const configs = files.filter((name) => /^(?!sentry).*\.config\.m?[jt]s$/.test(name));
      assert.deepEqual(
        names.sort(),
        [...folders.filter((f) => f !== '.github'), ...configs].sort(),
      );
    }
    const existing = ['index.html', 'scripts/mine.js'];
    for (const file of ['index.html', 'scripts/mine.js', 'model8.js', 'lib/a.js', 'e2e/site.js'])
      assert.ok(isOwners(file, existing, true), file);
    assert.ok(!isOwners('e2e/site.js', existing, false), 'a site has end-to-end tests');
    for (const file of ['apps/mobile/a.ts', 'scripts/x.mjs', 'package.json'])
      assert.ok(!isOwners(file, existing, true), file);
    assert.ok(!isOwners('model8.js', [], true), 'a repo with only a README');
  });
});

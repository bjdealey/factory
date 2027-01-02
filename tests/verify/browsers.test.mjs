// @ts-check
// browsers.mjs against a pretend Playwright, which wants a build that may not be installed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extensionSettings, newExtensionKey } from '../../plugins/factory/scripts/lib/product.mjs';

const CLI = fileURLToPath(new URL('../../plugins/factory/scripts/browsers.mjs', import.meta.url));
const PLAYWRIGHT = `const { existsSync } = require('node:fs');
const { join } = require('node:path');
exports.chromium = { launch: async () => {
  const path = join(process.env.PLAYWRIGHT_BROWSERS_PATH, 'shell-1259', 'shell');
  if (!existsSync(path)) throw new Error("browserType.launch: Executable doesn't exist at " + path + "\\nhelp");
  return { close: async () => {} };
} };`;

/** Windows lets only some accounts make a link to a file. Cloud sessions, where it's needed, run on Linux. */
const canLink = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-link-'));
  try {
    writeFileSync(join(dir, 'a'), '');
    symlinkSync(join(dir, 'a'), join(dir, 'b'));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

describe('browsers.mjs', () => {
  /** @type {string[]} */
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function machine({ playwright = true } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'factory-browsers-'));
    dirs.push(root);
    const [product, installed] = [join(root, 'product'), join(root, 'installed')];
    for (const dir of [product, installed]) mkdirSync(dir);
    if (playwright) {
      const at = join(product, 'node_modules', '@playwright', 'test');
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'index.js'), PLAYWRIGHT);
    }
    const run = (/** @type {string[]} */ ...args) => {
      const env = { ...process.env, NODE_PATH: '', PLAYWRIGHT_BROWSERS_PATH: installed };
      return spawnSync(process.execPath, [CLI, ...args], { env, cwd: product, encoding: 'utf8' });
    };
    return { product, installed, run };
  }

  it('keeps the installed folder when it has the build', () => {
    const { product, installed, run } = machine();
    mkdirSync(join(installed, 'shell-1259'));
    writeFileSync(join(installed, 'shell-1259', 'shell'), '');
    const out = run(product);
    assert.deepEqual([out.status, out.stdout], [0, `${installed}\n`], out.stderr);
    assert.ok(!existsSync(join(product, '.factory')));
  });

  it('links the missing build to the Chromium that is there, again and again', () => {
    const { product, installed, run } = machine();
    writeFileSync(join(installed, 'chromium'), 'the browser');
    for (let time = 0; time < 2; time += 1) {
      const out = run(product);
      const ours = join(product, '.factory', 'browsers');
      assert.deepEqual([out.status, out.stdout], [0, `${ours}\n`], out.stderr);
      assert.equal(readFileSync(join(ours, 'shell-1259', 'shell'), 'utf8'), 'the browser');
    }
  });

  it('starts the channel it is given, from the extension, and links the program that one wants', () => {
    const { product, installed, run } = machine({ playwright: false });
    const at = join(product, 'apps', 'extension', 'node_modules', '@playwright', 'test');
    mkdirSync(at, { recursive: true });
    const channels = PLAYWRIGHT.replace(
      'launch: async () => {',
      'launch: async ({ channel }) => {',
    );
    writeFileSync(join(at, 'index.js'), channels.replace("'shell-1259'", "channel + '-1259'"));
    mkdirSync(join(installed, 'chromium-1259'));
    writeFileSync(join(installed, 'chromium-1259', 'shell'), '');
    const there = run('--channel', 'chromium', product);
    assert.deepEqual([there.status, there.stdout], [0, `${installed}\n`], there.stderr);

    rmSync(join(installed, 'chromium-1259'), { recursive: true });
    writeFileSync(join(installed, 'chromium'), 'the browser');
    if (!canLink) return;
    const linked = run('--channel', 'chromium', product);
    const ours = join(product, '.factory', 'browsers');
    assert.deepEqual([linked.status, linked.stdout], [0, `${ours}\n`], linked.stderr);
    assert.equal(readFileSync(join(ours, 'chromium-1259', 'shell'), 'utf8'), 'the browser');
  });

  it('refuses a channel that is not a name', () => {
    const { product, run } = machine();
    for (const args of [['--channel'], ['--channel', '--x'], ['--channel', '/bin/sh', product]])
      assert.equal(run(...args).status, 2, args.join(' '));
  });

  it('uses the Playwright in .factory/ only when the product has none', () => {
    const { product, installed, run } = machine({ playwright: false });
    const put = (/** @type {string} */ folder, /** @type {string} */ build) => {
      const at = join(product, folder, 'node_modules', '@playwright', 'test');
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'index.js'), PLAYWRIGHT.replace('shell-1259', build));
    };
    put('.factory/playwright', 'spare-1');
    mkdirSync(join(installed, 'spare-1'));
    writeFileSync(join(installed, 'spare-1', 'shell'), '');
    const spare = run(product);
    assert.deepEqual([spare.status, spare.stdout], [0, `${installed}\n`], spare.stderr);
    put('.', 'own-1');
    const own = run(product);
    assert.equal(own.status, 1);
    assert.match(own.stderr, /own-1/);
  });

  it('installs what is missing, and nothing when Chromium starts', () => {
    const { product, installed, run } = machine({ playwright: false });
    const root = join(product, '..');
    const log = join(root, 'log');
    const note = (/** @type {string} */ name) =>
      `require('node:fs').appendFileSync(${JSON.stringify(log)}, '${name} ' + process.argv.slice(2).join(' ') + '\\n');`;
    const cli = `${note('playwright')}
const at = require('node:path').join(process.env.PLAYWRIGHT_BROWSERS_PATH, 'shell-1259');
require('node:fs').mkdirSync(at);
require('node:fs').writeFileSync(require('node:path').join(at, 'shell'), '');`;
    const npm = join(root, 'npm.cjs');
    writeFileSync(
      npm,
      `${note('npm')}
const { mkdirSync, writeFileSync } = require('node:fs');
mkdirSync('node_modules/@playwright/test', { recursive: true });
writeFileSync('node_modules/@playwright/test/index.js', ${JSON.stringify(PLAYWRIGHT)});
writeFileSync('node_modules/@playwright/test/cli.js', ${JSON.stringify(cli)});`,
    );
    process.env.FACTORY_NPM_BIN = npm;
    try {
      for (let time = 0; time < 2; time += 1) {
        const out = run('--install', product);
        assert.deepEqual([out.status, out.stdout], [0, `${installed}\n`], out.stderr);
        assert.equal(
          readFileSync(log, 'utf8'),
          'npm install --no-audit --no-fund @playwright/test@1\nplaywright install chromium\n',
        );
      }
      assert.ok(!existsSync(join(product, 'package.json')));
      rmSync(join(installed, 'shell-1259'), { recursive: true });
      assert.equal(run('--install', '--channel', 'chromium', product).status, 0);
      assert.match(readFileSync(log, 'utf8'), /\nplaywright install --no-shell chromium\n$/);
    } finally {
      delete process.env.FACTORY_NPM_BIN;
    }
    assert.equal(run('--install', '--x').status, 2);
  });

  it('exits 1 with the reason when nothing starts', () => {
    const { product, run } = machine();
    const none = run(product);
    assert.deepEqual([none.status, none.stdout], [1, '']);
    assert.match(none.stderr, /Executable doesn't exist/);
    assert.ok(!existsSync(join(product, '.factory')));
    const bare = machine({ playwright: false });
    assert.equal(bare.run(bare.product).status, 1);
    assert.equal(run('--x').status, 2);
  });
});

describe('browsers.mjs --picture', () => {
  /** It writes down what it was asked for, as the picture. A page on gone.test refuses. */
  const CAMERA = `exports.chromium = { launch: async (options) => ({
    close: async () => {},
    newPage: async (look) => {
      let asked;
      return {
        goto: async (url) => { asked = url; return { status: () => url.includes('gone.test') ? 403 : 200 }; },
        waitForTimeout: async () => {},
        screenshot: async ({ path }) =>
          require('node:fs').writeFileSync(path, JSON.stringify({ asked, options, look })),
      };
    },
  }) };`;
  /** @type {string[]} */
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  /** @param {string} platform @param {string} [from]  the folder that has Playwright */
  function product(platform, from) {
    const root = mkdtempSync(join(tmpdir(), 'factory picture-'));
    dirs.push(root);
    const write = (/** @type {string} */ path, /** @type {string} */ text) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    const settings = { name: 'p', owner: 'o', factoryRepo: 'o/factory', platforms: [platform] };
    const extension = extensionSettings(['https://www.example.com/*'], [], newExtensionKey());
    const own = platform === 'extension' ? { ...settings, extension } : settings;
    write('.factory/product.json', JSON.stringify(own));
    write('page one.html', '<p>x</p>');
    if (from !== undefined) write(`${from}node_modules/@playwright/test/index.js`, CAMERA);
    const run = (/** @type {string[]} */ ...args) => {
      const env = { ...process.env, NODE_PATH: '', PLAYWRIGHT_BROWSERS_PATH: '' };
      return spawnSync(process.execPath, [CLI, ...args], { env, cwd: root, encoding: 'utf8' });
    };
    return { root, run };
  }
  const TO = ['--to', '.factory/design/a.png', '--size', '390x844'];

  it('takes one of an address or a file, with one command for every platform', () => {
    for (const [platform, from, options] of /** @type {[string, string, object][]} */ ([
      ['web', '', {}],
      ['extension', 'apps/extension/', { channel: 'chromium' }],
      ['mobile', '.factory/playwright/', {}],
      ['web', '.factory/playwright/', {}],
    ])) {
      const { root, run } = product(platform, from);
      for (const [page, asked] of [
        ['https://example.com/list', /^https:\/\/example\.com\/list$/],
        ['page one.html', /^file:\/\/\/.*\/page%20one\.html$/],
      ]) {
        const out = run('--picture', String(page), ...TO);
        assert.equal(out.status, 0, out.stderr);
        const made = JSON.parse(readFileSync(join(root, '.factory/design/a.png'), 'utf8'));
        assert.match(made.asked, /** @type {RegExp} */ (asked));
        assert.deepEqual(made.options, options);
        const viewport = { width: 390, height: 844 };
        assert.deepEqual(made.look, { viewport, deviceScaleFactor: 2 });
      }
    }
  });

  it('makes none of a page that refuses, or without a browser, and says so', () => {
    const { root, run } = product('web', '');
    const refused = run('--picture', 'https://gone.test/', ...TO);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /https:\/\/gone\.test\/: it answered 403/);
    assert.ok(!existsSync(join(root, '.factory/design/a.png')));
    const none = product('mobile').run('--picture', 'page one.html', ...TO);
    assert.equal(none.status, 1);
    assert.match(none.stderr, /browsers\.mjs" --install "/);
  });

  it('refuses bad usage', () => {
    const { run } = product('web', '');
    for (const args of [
      ['--picture', 'no such.html', ...TO],
      ['--picture', 'page one.html'],
      ['--picture', 'page one.html', '--to', 'a.png', '--size', '390'],
      ['--picture', 'page one.html', '--to', 'a.txt', '--size', '390x844'],
      ['--picture', 'page one.html', ...TO, '--other'],
    ]) {
      const { status, stderr } = run(...args);
      assert.equal(status, 2, args.join(' '));
      assert.match(stderr, /usage: node browsers\.mjs/);
    }
  });
});

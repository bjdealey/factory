// @ts-check
// Cycle 5, R1: check-design.mjs against a drawn extension, with a pretend Playwright. tests/ship-extension/flows.test.mjs
// makes real pictures.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readPage } from '../../plugins/factory/scripts/lib/design-page.mjs';
import { readControls } from '../../plugins/factory/scripts/lib/design.mjs';
import { extensionSettings, newExtensionKey } from '../../plugins/factory/scripts/lib/product.mjs';

const at = (/** @type {string} */ path) => fileURLToPath(new URL(path, import.meta.url));
const CLI = at('../../plugins/factory/scripts/check-design.mjs');
const FIXTURE = at('../fixtures/design/');
const SCREENS = readFileSync(join(FIXTURE, 'screens.json'), 'utf8');
const REFERENCE = JSON.parse(readFileSync(join(FIXTURE, 'reference.json'), 'utf8'));
const SETTINGS = { name: 'p', owner: 'o', factoryRepo: 'o/factory' };
const KEY = newExtensionKey();

/** The first bytes of a PNG, up to its height, and then this text. @param {number} width @param {string} text */
const png = (width, text) => {
  const start = Buffer.from('89504e470d0a1a0a0000000d494844520000000000000064', 'hex');
  start.writeUInt32BE(width, 16);
  return Buffer.concat([start, Buffer.from(text)]);
};
/** Its picture says what it was asked for. A page asks for what a comment in it says, and is as wide as one says. */
const PLAYWRIGHT = `const png = ${png};
exports.chromium = { launch: async (options = {}) => ({
  close: async () => {},
  newContext: async (look) => {
    let handler;
    const ask = async (url) => {
      let got;
      await handler({
        request: () => ({ url: () => url }),
        fulfill: async ({ body }) => { got = body; },
        abort: async () => { got = 'refused'; },
      });
      return got;
    };
    let html;
    return {
      close: async () => {},
      route: async (_, h) => { handler = h; },
      newPage: async () => ({
        goto: async (url) => {
          html = await ask(url);
          for (const [, other] of html.matchAll(/<!-- asks (\\S+) -->/g))
            if ((await ask(other)) !== 'refused') throw new Error('it was answered');
        },
        screenshot: async (how) => {
          const full = Math.max(look.viewport.width, Number(/<!-- is (\\d+) wide -->/.exec(html)?.[1] ?? 0));
          return png(2 * (how.clip?.width ?? full), JSON.stringify({ ...options, ...look, ...how }));
        },
      }),
    };
  },
}) };`;

describe('check-design.mjs', () => {
  /** @type {string[]} */
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** A product with the drawn screens. @param {{ platform?: string, playwright?: string }} [options] */
  function product({ platform = 'extension', playwright = 'apps/extension' } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'factory design-'));
    dirs.push(root);
    const design = join(root, 'spec', 'design');
    cpSync(FIXTURE, design, { recursive: true });
    const write = (/** @type {string} */ path, /** @type {unknown} */ text) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      const plain = typeof text === 'string' || Buffer.isBuffer(text);
      writeFileSync(join(root, path), plain ? text : JSON.stringify(text));
    };
    const settings = {
      ...{ ...SETTINGS, platforms: [platform] },
      ...(platform === 'extension' && {
        extension: extensionSettings(['https://www.example.com/*'], [], KEY),
      }),
    };
    write('.factory/product.json', settings);
    if (playwright) write(`${playwright}/node_modules/@playwright/test/index.js`, PLAYWRIGHT);
    const run = (/** @type {string[]} */ ...args) => {
      const env = { ...process.env, NODE_PATH: '', PLAYWRIGHT_BROWSERS_PATH: '' };
      const out = spawnSync(process.execPath, [CLI, ...args], { env, cwd: root, encoding: 'utf8' });
      const json = out.stdout ? JSON.parse(out.stdout) : null;
      const problems = (json?.problems ?? []).map(
        (/** @type {{ file: string, problem: string }} */ p) => `${p.file}: ${p.problem}`,
      );
      return { status: out.status, stderr: out.stderr, json, problems };
    };
    const read = (/** @type {string} */ name) => readFileSync(join(design, name), 'utf8');
    return {
      ...{ root, run, write, read },
      has: (/** @type {string} */ name) => existsSync(join(design, name)),
      picture: (/** @type {string} */ name) =>
        JSON.parse(readFileSync(join(design, name)).subarray(24).toString()),
      /** Changes screens.json. @param {(design: any) => void} change */
      screens: (change) => {
        const json = JSON.parse(SCREENS);
        change(json);
        write('spec/design/screens.json', json);
      },
      /** Puts this in the page of the shortlist in use. @param {string} html */
      page: (html) =>
        write(
          'spec/design/shortlist.html',
          readFileSync(join(FIXTURE, 'shortlist.html'), 'utf8').replace(
            '</body>',
            `${html}</body>`,
          ),
        ),
    };
  }
  /** One whose pictures are made. @param {Parameters<typeof product>[0]} [options] */
  function whole(options) {
    const p = product(options);
    const made = p.run('--make');
    assert.deepEqual([made.status, made.problems], [0, []], made.stderr);
    return p;
  }
  /** The one problem there is. @param {ReturnType<typeof product>} p */
  function only(p) {
    const { status, problems, json } = p.run();
    assert.equal(status, 1);
    assert.equal(json.ok, false);
    assert.equal(problems.length, 1, problems.join('\n'));
    return problems[0];
  }
  const IN_USE = 'spec/design/shortlist.html: ';

  it('passes a whole design, with every control once and none of the site', () => {
    const p = whole();
    const { status, json, stderr } = p.run();
    assert.equal(status, 0, stderr);
    assert.deepEqual(Object.keys(json), ['ok', 'problems', 'screens', 'controls']);
    assert.equal(json.ok, true);
    const controls = [
      ['example', 'opens an example listing'],
      ['open', 'opens the listing'],
      ['remove', 'takes it off the list'],
      ['sold', 'shows those that were sold'],
      ['again', 'reads the list again'],
    ].map(([id, does]) => ({ control: `shortlist.${id}`, screen: 'shortlist', does }));
    controls.push({
      ...{ control: 'panel.save', screen: 'panel', does: 'puts the listing on the shortlist' },
    });
    assert.deepEqual(json.controls, controls);
    assert.deepEqual(readControls(p.root), controls);
    assert.deepEqual(
      json.screens.map((/** @type {any} */ s) => [s.id, s.width, s.states['nothing-found']]),
      [
        ['shortlist', 360, null],
        ['panel', 1280, null],
      ],
    );
    assert.deepEqual(json.screens[0].states['in-use'], {
      page: 'spec/design/shortlist.html',
      pictures: ['spec/design/shortlist.png', 'spec/design/shortlist.dark.png'],
    });
  });

  it('has nothing to check without the folder, and refuses a folder without screens.json', () => {
    const p = product();
    rmSync(join(p.root, 'spec'), { recursive: true });
    for (const args of [[], ['--make']]) {
      const { status, json, stderr } = p.run(...args);
      assert.equal(status, 0);
      assert.deepEqual(json, { ok: true, problems: [], screens: [], controls: [] });
      assert.match(stderr, /nothing to check/);
    }
    assert.equal(readControls(p.root), null);
    mkdirSync(join(p.root, 'spec/design'), { recursive: true });
    assert.match(only(p), /^spec\/design\/screens\.json: it can't be read: it isn't there/);
    assert.throws(() => readControls(p.root), /screens\.json/);
  });

  it('refuses bad usage', () => {
    const p = product();
    for (const args of [['--other'], ['more'], ['--root'], ['--root', 'no-such-folder']]) {
      const { status, stderr } = p.run(...args);
      assert.equal(status, 2, args.join(' '));
      assert.match(stderr, /usage: node check-design\.mjs/);
    }
  });

  it('refuses each fault of screens.json', () => {
    const p = whole();
    for (const [change, why] of /** @type {[(d: any) => void, RegExp][]} */ ([
      [(d) => (d.screens = []), /no screen/],
      [(d) => delete d.screens[0].states.failed, /shortlist: its state "failed" is missing/],
      [(d) => (d.screens[0].states.empty = null), /shortlist: "empty" isn't a state/],
      [(d) => (d.screens[0].states['in-use'] = null), /shortlist: "in-use" can't be null/],
      [(d) => delete d.screens[0].why, /shortlist: "why" has no reason for no "nothing-found"/],
      [(d) => (d.screens[0].why['nothing-found'] = ' '), /"why" has no reason/],
      [(d) => delete d.screens[0].title, /shortlist: it has no "title"/],
      [(d) => (d.screens[1].id = 'a.b'), /a\.b: its id must be/],
      [
        (d) => Object.assign(d.screens[1], { on: 'page', width: 1280 }),
        /panel: "on" can only be "site"/,
      ],
      [(d) => delete d.screens[0].width, /shortlist: it needs a "width".*popup/],
      [(d) => (d.screens[0].width = '360'), /shortlist: its "width" must be a whole number/],
      [(d) => (d.dark = 'yes'), /"dark" must be true or false/],
      [(d) => (d.screens[1].states['in-use'] = '../a.html'), /can't be read: panel's state/],
    ])) {
      p.screens(change);
      const all = p.run();
      assert.equal(all.status, 1, String(why));
      const found = all.problems.filter((/** @type {string} */ one) =>
        one.startsWith('spec/design/screens.json: '),
      );
      assert.equal(found.length, 1, all.problems.join('\n'));
      assert.match(found[0], why);
    }
    p.screens((d) => (d.screens[1].id = 'shortlist'));
    assert.match(only(p), /shortlist: another screen has the same id/);
    p.write('spec/design/screens.json', '{');
    assert.match(only(p), /^spec\/design\/screens\.json: it can't be read/);
  });

  it('refuses a page that is missing, is used twice, or is not text, by its file', () => {
    const p = whole();
    p.screens((d) => (d.screens[1].states.failed = 'panel.failed.html'));
    assert.match(
      only(p),
      /^spec\/design\/panel\.failed\.html: it's missing, and is panel's "failed"/,
    );
    // Linux wouldn't find it.
    p.screens((d) => (d.screens[1].states['in-use'] = 'Panel.html'));
    assert.match(only(p), /^spec\/design\/Panel\.html: it's missing/);
    p.screens((d) => (d.screens[1].states.failed = 'panel.html'));
    assert.match(only(p), /^spec\/design\/panel\.html: it's the page of panel's "in-use" and of/);
    p.write('spec/design/screens.json', SCREENS);
    writeFileSync(join(p.root, 'spec/design/panel.html'), Buffer.from('\ufeff<p>', 'utf16le'));
    assert.match(only(p), /^spec\/design\/panel\.html: it isn't UTF-8 text/);
  });

  it('refuses a control without its id or what it does, or with the id of another', () => {
    const p = product();
    for (const [html, why] of /** @type {[string, RegExp][]} */ ([
      ['<button>Go</button>', /its <button> has no data-control/],
      ['<a href="/x" data-does="goes">x</a>', /its <a href="\/x"> has no data-control/],
      ['<select data-control="sort"></select>', /its control "sort" has no data-does/],
      ['<input name="q" data-control="q" data-does=" ">', /its control "q" has no data-does/],
      ['<div role="switch" data-does="turns">x</div>', /its <div> has no data-control/],
      ['<p data-control="a,b" data-does="goes">x</p>', /"a,b" must have an id of letters/],
      ['<button data-control="open" data-does="shuts it">x</button>', /"open" does "shuts it"/],
      ['<div data-site><button>x</button></div>', /data-site, which is only for/],
    ])) {
      p.page(html);
      const found = p.run().problems.filter((/** @type {string} */ one) => one.startsWith(IN_USE));
      assert.ok(
        found.some((/** @type {string} */ one) => why.test(one)),
        `${html}\n${found.join('\n')}`,
      );
      assert.throws(() => readControls(p.root), why);
    }
  });

  it('refuses data-site on a product that is no extension', () => {
    const p = product({ platform: 'web' });
    const { problems } = p.run();
    assert.ok(
      problems.some((/** @type {string} */ one) => /panel\.html: it has data-site/.test(one)),
    );
    assert.ok(
      problems.some((/** @type {string} */ one) => /only an extension has a screen/.test(one)),
    );
  });

  it('refuses a page that runs or loads something, and never makes its picture', () => {
    const p = product();
    p.page('<img src="https://example.com/a.png">');
    const { status, problems } = p.run('--make');
    assert.equal(status, 1);
    assert.match(problems[0], /^spec\/design\/shortlist\.html: its <img> has src="https:/);
    assert.ok(!p.has('shortlist.png'));
    assert.ok(p.has('shortlist.failed.png'));
  });

  it('refuses a missing picture and an old one, and makes only those', () => {
    const p = product();
    const before = p.run();
    assert.equal(before.status, 1);
    assert.equal(before.problems.length, 8);
    assert.match(before.problems.join('\n'), /^spec\/design\/shortlist\.png: it's missing/m);
    assert.equal(p.run('--make').status, 0);

    const pages = ['panel', 'shortlist', 'shortlist.failed', 'shortlist.first-use'];
    for (const name of pages)
      for (const end of ['png', 'dark.png'])
        p.write(`spec/design/${name}.${end}`, png(name === 'panel' ? 2560 : 720, 'kept'));
    assert.equal(p.run('--make').status, 0);
    assert.match(p.read('panel.png'), /kept$/);

    p.page('<p>More</p>');
    rmSync(join(p.root, 'spec/design/panel.dark.png'));
    const old = p.run().problems;
    assert.equal(old.length, 3, old.join('\n'));
    assert.match(
      old.join('\n'),
      /^spec\/design\/shortlist\.dark\.png: it's older than .*list\.html/m,
    );
    assert.match(old.join('\n'), /^spec\/design\/panel\.dark\.png: it's missing/m);
    assert.equal(p.run('--make').status, 0);
    for (const name of pages)
      for (const end of ['png', 'dark.png']) {
        const remade = name === 'shortlist' || `${name}.${end}` === 'panel.dark.png';
        assert.equal(!p.read(`${name}.${end}`).endsWith('kept'), remade, `${name}.${end}`);
      }
  });

  it('takes the picture as the screen is: its width, light and dark, whole, sharp and still', () => {
    const p = whole();
    const light = p.picture('shortlist.png');
    assert.equal(light.viewport.width, 360);
    assert.equal(p.picture('panel.png').viewport.width, 1280);
    assert.deepEqual(
      [light.colorScheme, p.picture('shortlist.dark.png').colorScheme],
      ['light', 'dark'],
    );
    const { javaScriptEnabled, deviceScaleFactor, fullPage, animations, channel } = light;
    assert.deepEqual(
      { javaScriptEnabled, deviceScaleFactor, fullPage, animations, channel },
      {
        ...{ javaScriptEnabled: false, deviceScaleFactor: 2, fullPage: true },
        ...{ animations: 'disabled', channel: 'chromium' },
      },
    );

    for (const [platform, width] of /** @type {const} */ ([
      ['web', 1280],
      ['mobile', 375],
    ])) {
      const playwright = platform === 'mobile' ? '.factory/playwright' : '.';
      const other = product({ platform: 'web', playwright });
      if (platform === 'mobile') {
        const mobile = { id: 'com.example.app', stores: ['ios'], expoProject: '', ascApp: '' };
        other.write('.factory/product.json', { ...SETTINGS, platforms: [platform], mobile });
      }
      other.screens((d) => {
        d.screens.pop();
        delete d.screens[0].width;
        d.dark = false;
      });
      const made = other.run('--make');
      assert.deepEqual([made.status, made.problems], [0, []], made.stderr);
      const picture = other.picture('shortlist.png');
      assert.deepEqual([picture.viewport.width, picture.channel], [width, undefined]);
      assert.ok(!other.has('shortlist.dark.png'));
    }
  });

  it("refuses a picture of another width, and a file that isn't a picture", () => {
    const p = whole();
    p.screens((d) => (d.screens[0].width = 900));
    const { status, problems } = p.run();
    assert.equal(status, 1);
    assert.equal(problems.length, 6, problems.join('\n'));
    assert.match(problems[0], /first-use\.png: it's 360 wide, and the screen is 900: run/);
    assert.equal(p.run('--make').status, 0);
    assert.equal(p.picture('shortlist.png').viewport.width, 900);

    for (const no of ['', 'not a picture, but long enough to hold a width']) {
      p.write('spec/design/panel.png', no);
      assert.match(only(p), /^spec\/design\/panel\.png: it isn't a PNG picture/);
    }
    assert.equal(p.run('--make').status, 0);
  });

  it('takes a page that is too wide as wide as its screen, so its picture stays current', () => {
    const p = product();
    p.page('<!-- is 500 wide -->');
    const made = p.run('--make');
    assert.deepEqual([made.status, made.problems], [0, []], made.stderr);
    assert.deepEqual(p.picture('shortlist.png').clip, { x: 0, y: 0, width: 360, height: 50 });
  });

  it('never keeps a dark picture of an older page', () => {
    const p = whole();
    p.screens((d) => (d.dark = false));
    assert.equal(p.run('--make').status, 0);
    assert.ok(p.has('shortlist.dark.png'), 'it is still of its page');
    p.page('<p>More</p>');
    assert.equal(p.run('--make').status, 0);
    assert.ok(!p.has('shortlist.dark.png'));
    assert.ok(p.has('panel.dark.png'));
    p.write('spec/design/screens.json', SCREENS);
    assert.match(p.run().problems[0], /^spec\/design\/shortlist\.dark\.png: it's missing/);
    // Else the picture of one page would be taken for the dark one of another.
    p.screens((d) => {
      d.dark = false;
      d.screens[1].states.failed = 'panel.dark.html';
    });
    p.write('spec/design/panel.dark.html', '<p>x</p>');
    assert.match(p.run().problems.join('\n'), /panel\.dark\.html: its name can't end in \.dark/);
  });

  it('takes a page for the same whatever its line ends are, and for another when its text changes', () => {
    const p = whole();
    const digests = JSON.parse(p.read('digests.json'));
    assert.deepEqual(Object.keys(digests), [
      ...['panel.html', 'shortlist.failed.html', 'shortlist.first-use.html', 'shortlist.html'],
    ]);
    for (const digest of Object.values(digests)) assert.match(digest, /^[\da-f]{64}$/);
    const text = p.read('panel.html').replaceAll('\r\n', '\n');
    for (const end of ['\n', '\r\n']) {
      p.write('spec/design/panel.html', text.replaceAll('\n', end));
      assert.equal(p.run().status, 0);
    }
    p.write('spec/design/panel.html', text.replace('Oak', 'Ash'));
    assert.equal(p.run().problems.length, 2);
    p.write('spec/design/digests.json', '[');
    assert.ok(
      p.run().problems.some((/** @type {string} */ one) => /digests\.json: it can't be/.test(one)),
    );
    assert.equal(p.run('--make').status, 0);
  });

  it('refuses every request while a picture is made, and a page that made one', () => {
    const p = product();
    p.page('<!-- asks https://example.com/late.png -->');
    const { status, problems } = p.run('--make');
    assert.equal(status, 1);
    const [first, ...rest] = problems;
    assert.match(
      first,
      /^spec\/design\/shortlist\.html: it asked for https:\/\/example\.com\/late/,
    );
    assert.equal(rest.length, 2);
    assert.ok(!p.has('shortlist.png'));
    assert.ok(!('shortlist.html' in JSON.parse(p.read('digests.json'))));
  });

  it('exits 3 without a browser, with the checks done and the command that puts one there', () => {
    const p = product({ playwright: '' });
    p.page('<button>Go</button>');
    const { status, json, problems, stderr } = p.run('--make');
    assert.equal(status, 3);
    assert.equal(json.ok, false);
    assert.ok(problems.some((/** @type {string} */ one) => one.startsWith(IN_USE)));
    assert.equal(json.controls.length, 6);
    const [, command] = /\n(node .*)\n$/.exec(stderr) ?? [];
    const path = '"[^"\\\\]+"';
    assert.match(command, new RegExp(`^node ${path} --install --channel chromium ${path}$`));

    // As written, in this system's own shell, with a pretend npm that puts the pretend Playwright there.
    p.write(
      'npm.mjs',
      `import { mkdirSync, writeFileSync } from 'node:fs';
mkdirSync('node_modules/@playwright/test', { recursive: true });
writeFileSync('node_modules/@playwright/test/index.js', ${JSON.stringify(PLAYWRIGHT)});`,
    );
    const env = { ...process.env, NODE_PATH: '', FACTORY_NPM_BIN: join(p.root, 'npm.mjs') };
    const put = spawnSync(command, { shell: true, env, cwd: tmpdir(), encoding: 'utf8' });
    assert.equal(put.status, 0, put.stderr);
    assert.ok(existsSync(join(p.root, '.factory/playwright/node_modules')));
    p.write('spec/design/shortlist.html', readFileSync(join(FIXTURE, 'shortlist.html'), 'utf8'));
    assert.equal(p.run('--make').status, 0);
  });

  it('needs no browser when every picture is there', () => {
    const p = whole();
    rmSync(join(p.root, 'apps'), { recursive: true });
    assert.equal(p.run('--make').status, 0);
  });

  it('needs a match in reference.json, or a reason', () => {
    const p = whole();
    const { source, match } = REFERENCE;
    const why = 'no reference could be reached';
    for (const fine of [
      { source, match },
      { source, match: { ...match, ok: true, off: [] } },
      { source, match: { ...match, parts: 20, within: 17 } },
      { source, match: { ...match, within: 3 }, why: 'two references, three tries each' },
      // A product that keeps its own look: its main screen was measured, and not rebuilt.
      { source: { ...source, product: 'This one' }, why: 'the look is its own', measures: {} },
      { source: null, why },
    ]) {
      p.write('spec/design/reference.json', fine);
      const { status, problems } = p.run();
      assert.deepEqual([status, problems], [0, []], JSON.stringify(fine));
    }
    for (const [reference, says] of /** @type {[unknown, RegExp][]} */ ([
      ['{', /can't be read/],
      [[], /isn't an object/],
      [{}, /its "source" needs/],
      [{ match }, /its "source" needs/],
      [{ source: null }, /no "why" says why/],
      [{ source: null, match, why: ' ' }, /no "why" says why/],
      [{ source: { ...source, screen: '' }, match }, /its "source" needs/],
      // The reason for the source is not one for having no match.
      [{ source }, /it has no "match"/],
      [{ source, match: { ...match, within: 12 } }, /its "match" isn't one/],
      [{ source, match: { ...match, parts: 9, within: 9 } }, /its "match" isn't one/],
      [{ source, match: { ...match, within: 16 } }, /its "match" isn't one/],
      [{ source, match: { ...match, limit: 3 } }, /its "match" isn't one/],
      [{ source, match: { ...match, ok: false } }, /its "match" isn't one/],
      [{ source, match: { parts: '15', within: '15', limit: 2 } }, /its "match" isn't one/],
    ])) {
      p.write('spec/design/reference.json', reference);
      const found = only(p);
      assert.ok(found.startsWith('spec/design/reference.json: '), found);
      assert.match(found, says);
    }
    rmSync(join(p.root, 'spec/design/reference.json'));
    assert.match(only(p), /^spec\/design\/reference\.json: it's missing/);
  });

  it("says when the product's settings can't be read", () => {
    const p = product();
    p.write('.factory/product.json', '{');
    assert.match(only(p), /^\.factory\/product\.json: /);
  });
});

describe('what a page may have', () => {
  const unsafe = (/** @type {string} */ html) => readPage(html).unsafe;

  for (const html of [
    '<a href="https://example.com/a">a link</a><a href="mailto:a@example.com">b</a>',
    '<form action="/search"><input></form>',
    '<img src="data:image/png;base64,AA==" alt="url(https://example.com)">',
    '<img srcset="data:image/png;base64,AA== 1x, data:image/png;base64,BB== 2x">',
    '<style>@font-face { font-family: A; src: url(data:font/woff2;base64,AA==), local("B") }</style>',
    '<style>a { fill: url(#b); content: "@import \\" url(https://example.com)" }</style>',
    '<style>/* @import "a.css"; url(a.png) */</style>',
    '<p style="background: url(&quot;data:image/png;base64,AA==&quot;)">x</p>',
    '<svg><rect fill="url(#a)"/><use href="#b"/><image href="data:image/png;base64,AA=="/></svg>',
    '<!-- <script></script> --><!--><p>x</p><!-- --!><p title="<script>">1 < 2</p>',
    '<title><script></title><textarea><img src="a.png"></textarea>',
    '<meta name="viewport" content="width=device-width"><meta charset="utf-8">',
    '<p title="doesn&rsquo;t &frac12; &copy; &amp; &lpar;">&hellip; &eacute;</p>',
    '<a href="https://example.com/?a=1&amp;b=2&copy=3&c=4">x</a>',
    '<svg></svg><style>a { &:hover { b: c } & i { b: c } }</style>',
    '<p data-src="https://example.com" title="onclick=x">javascript: is a word</p>',
  ])
    it(`takes ${html}`, () => assert.deepEqual(unsafe(html), []));

  for (const html of [
    // Scripts.
    ...['<script>x</script>', '<SCRIPT src=a.js></SCRIPT>', '<noscript>x</noscript>'],
    ...['<p onclick="x">', '<svg/onload=x>', '<p title="a"onclick=x>', "<p title='>' ONCLICK = x>"],
    ...['<a href="javascript:x">', '<a href=" java&#115;cript:x">', '<a href="java&Tab;script:x">'],
    ...['<a href="java\nscript&colon;x">', '<form action="javascript:x">'],
    ...['<button formaction="javascript:x">', '<svg><a xlink:href="javascript:x"></a></svg>'],
    '<svg><a><set attributeName="href" to="javascript:x"/></a></svg>',
    // Other files and addresses.
    ...['<link rel="stylesheet" href="a.css">', '<link rel="preconnect" href="https://a.example">'],
    ...['<base href="https://a.example">', '<meta http-equiv="Refresh" content="0;url=a.html">'],
    ...['<iframe src="a.html"></iframe>', '<iframe srcdoc="<p>"></iframe>', '<embed src="a">'],
    ...['<object data="a.svg"></object>', '<frameset><frame src="a"></frameset>'],
    ...['<img src="a.png">', '<img src=//a.example/b.png>', '<img src="">', '<image src="a.png">'],
    ...['<img srcset="a.png 2x">', '<img srcset="data:image/png,A 1x, https://a.example/b 2x">'],
    ...['<picture><source srcset="2x"></picture>', '<video poster="a.png"></video>'],
    ...['<video src="a.mp4"></video>', '<audio><source src="a.mp3"></audio>', '<track src="a">'],
    ...['<input type="image" src="a.png">', '<body background="a.png">', '<a ping="/b" href="/c">'],
    ...['<svg><use href="a.svg#b"/></svg>', '<svg><use xlink:href="https://a.example/b#c"/></svg>'],
    ...['<svg><image href="a.png"/></svg>', '<svg><feImage href="a.png"/></svg>'],
    // Styles.
    ...['<style>@import "a.css";</style>', '<style>@IMPORT url(data:text/css,a)</style>'],
    ...['<style>@\\69mport "a.css";</style>', '<style>a { b: url(a.png) }</style>'],
    ...['<style>a { b: url( "https://a.example" ) }</style>', "<style>a { b: URL('a') }</style>"],
    ...['<style>a { b: \\75 rl(a.png) }</style>', '<style>a { --b: url(//a.example) }</style>'],
    ...['<style>a { b: image-set("a.png" 1x) }</style>', '<style>/* */ a { b: url(a) } /*</style>'],
    '<style>a { b: "x\n; c: url(a.png) }</style>',
    '<style>@font-face { src: local("A"), url(a.woff2) }</style>',
    ...['<p style="background:url(a.png)">', '<p style="background:url&#40;a.png)">'],
    ...[
      '<svg><rect fill="url(https://a.example#b)"/></svg>',
      '<svg><style>@import "a"</style></svg>',
    ],
    // What only looks like a comment, or like text.
    ...['<!--><script>x</script>-->', '<!-- --!><img src="a">-->', '<!x "><img src="a">">'],
    ...['<title></title ><img src="a">', '<style></styled></style><img src="a">'],
    '<svg><style><img src=a></style></svg>',
    // Characters that are written as others.
    ...['<p style="background:url&lpar;a.png)">', '<p style="background:&bsol;75rl(a.png)">'],
    ...['<svg><rect filter="url&lpar;a#b)"/></svg>', '<a href="/&unknown;">x</a>'],
    // These two aren't quotes to a browser.
    ...['<p style="a:&quot=b;c:url(a);d:&quot=">', '<p style="a:&Quot;b;c:url(a);d:&Quot;">'],
    ...[
      '<svg><style>a{b:url&#40;a.png)}</style></svg>',
      '<svg><style>@&#105;mport "a"</style></svg>',
    ],
    '<math><style>a{b:url&lpar;a.png)}</style></math>',
    // A no-break space isn't left out, so these are names of files.
    ...['<img src="&nbsp;data:image/png,A">', '<svg><image href="&nbsp;#a"/></svg>'],
    ...[
      '<img srcset="data:image/png,A&nbsp;1x, a.png">',
      '<img srcset="\u00a0data:image/png,A 1x">',
    ],
    '<style>a { b: url("\u00a0data:image/png,A") }</style>',
    '<svg><style><a title="</style><img src=a onerror=x>"></style></svg>',
    '<svg><![CDATA[><a title="]]><img src=a>">',
  ])
    it(`refuses ${JSON.stringify(html)}`, () => assert.notDeepEqual(unsafe(html), []));
});

describe('the controls of a page', () => {
  const names = (/** @type {string} */ html) => readPage(html).controls.map(({ id }) => id);

  it('asks it of everything that can be pressed, filled in, chosen or followed', () => {
    for (const html of [
      ...['<a href="/">x</a>', '<button>x</button>', '<input>', '<INPUT TYPE=radio>'],
      ...['<select></select>', '<textarea></textarea>', '<details><summary>x</summary></details>'],
      ...['<div role="button">x</div>', '<div role="tab">x</div>', '<p contenteditable>x</p>'],
      ...['<svg><a href="/">x</a></svg>', '<svg><a xlink:href="/">x</a></svg>'],
      ...['<a role="button">x</a>', '<input type="&nbsp;hidden">'],
    ])
      assert.equal(readPage(html).faults.length, 2, html);
    for (const html of [
      ...['<p>x</p>', '<input type="hidden">', '<label>x</label>'],
      '<a aria-current="page">x</a>',
    ])
      assert.deepEqual(readPage(html).faults, [], html);
  });

  it('reads what it does as one line', () => {
    const html = '<button data-does=" saves\n   it &amp; shuts " data-control=save>x</button>';
    assert.deepEqual(readPage(html).controls, [{ id: 'save', does: 'saves it & shuts' }]);
  });

  it("ignores what is the site's, and only that", () => {
    const control = (/** @type {string} */ id) => `<b data-control="${id}" data-does="x">x</b>`;
    const html = `<div data-site><div><button>x</button></div><br><p>${control('a')}</div>${control('b')}`;
    const read = readPage(html);
    assert.deepEqual([read.faults, read.site], [[], true]);
    assert.deepEqual(names(html), ['b']);
    assert.deepEqual(names(`<button data-site>x</button>${control('c')}`), ['c']);
    for (const open of [
      `<ul><li data-site>x</ul>${control('d')}`,
      `<div data-site>x ${control('d')}`,
    ])
      assert.match(readPage(open).faults.join(), /data-site> isn't closed/);
  });
});

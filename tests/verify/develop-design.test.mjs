// @ts-check
// develop-design.mjs: the drawn screens as develop has them, whatever branch the checkout is on.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../../plugins/factory/scripts/develop-design.mjs', import.meta.url),
);
const made = /** @type {string[]} */ ([]);
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })));

/** Bytes that are no text, and a line end that a checkout on Windows would change. */
const PICTURE = Buffer.from([0x89, 0x50, 0x0d, 0x0a, 0xff, 0x00, 0x0a]);
const SCREENS = {
  screens: [
    {
      ...{ id: 'list', title: 'List' },
      states: { 'first-use': null, 'in-use': 'list.html', failed: 'list.failed.html' },
    },
  ],
  dark: true,
};
/** @type {Record<string, string | Buffer>} */
const WHOLE = {
  'screens.json': JSON.stringify(SCREENS),
  ...{ 'list.html': '<h1>List</h1>\n', 'list.png': PICTURE, 'list.dark.png': PICTURE },
  ...{ 'list.failed.html': '<p>\n', 'list.failed.png': PICTURE, 'list.failed.dark.png': PICTURE },
};

/** A checkout on main, whose origin has these files in spec/design/ on develop. @param {Record<string, string | Buffer>} files */
function product(files) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-develop-design-'));
  made.push(dir);
  const git = (/** @type {string[]} */ ...args) => {
    const who = [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      '-c',
      'core.autocrlf=false',
    ];
    const out = spawnSync('git', [...who, ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
  };
  git('init', '-q', '-b', 'main');
  git('init', '-q', '--bare', 'origin.git');
  git('remote', 'add', 'origin', join(dir, 'origin.git'));
  git('commit', '-q', '--allow-empty', '-m', 'start');
  git('switch', '-q', '-c', 'work');
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(dir, 'spec', 'design', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    git('add', `spec/design/${name}`);
  }
  git('commit', '-q', '--allow-empty', '-m', 'design');
  git('push', '-q', 'origin', 'work:develop');
  git('switch', '-q', 'main');
  // What this checkout knew of develop is older, or nothing.
  git('update-ref', '-d', 'refs/remotes/origin/develop');
  return dir;
}

/** @param {string} dir @param {string[]} args @returns {Promise<{ code: number, out: string, err: string }>} */
const run = (dir, ...args) =>
  new Promise((resolve) => {
    const env = { ...process.env, FACTORY_DIR: join(dir, '.factory') };
    execFile(process.execPath, [SCRIPT, ...args], { cwd: dir, env }, (err, out, text) =>
      resolve({ code: err ? Number(err.code) : 0, out, err: text }),
    );
  });

describe('develop-design.mjs', () => {
  it("puts develop's pages and pictures in a folder, byte for byte", async () => {
    const dir = product(WHOLE);
    const { code, out, err } = await run(dir);
    assert.equal(code, 0, err);
    const { folder, screens } = JSON.parse(out);
    const design = 'spec/design/';
    assert.deepEqual(screens, [
      {
        id: 'list',
        states: [
          {
            state: 'in-use',
            files: [`${design}list.html`, `${design}list.png`, `${design}list.dark.png`],
          },
          {
            state: 'failed',
            files: ['html', 'png', 'dark.png'].map((end) => `${design}list.failed.${end}`),
          },
        ],
      },
    ]);
    for (const [name, bytes] of Object.entries(WHOLE))
      assert.deepEqual(readFileSync(join(folder, design, name)), Buffer.from(bytes), name);
  });

  it('works for reviewers that start at the same time, and puts back a file that was changed', async () => {
    const dir = product(WHOLE);
    const runs = await Promise.all([run(dir), run(dir), run(dir), run(dir)]);
    for (const { code, err } of runs) assert.equal(code, 0, err);
    const { folder } = JSON.parse(runs[0].out);
    writeFileSync(join(folder, 'spec/design/list.png'), 'another picture');
    assert.equal((await run(dir)).code, 0);
    assert.deepEqual(readFileSync(join(folder, 'spec/design/list.png')), PICTURE);
    assert.equal(readdirSync(dirname(folder)).length, 1, 'nothing is left behind');
  });

  it('leaves out what is in data: addresses, and breaks long lines, in the copies only', async () => {
    const data = 'AbC+/9'.repeat(40_000);
    const svg = `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'>${'<g></g>'.repeat(900)}</svg>`;
    const rows = Array.from(
      { length: 300 },
      (_, n) => `<li><a href="#" data-control="open">Row ${n}</a></li>`,
    );
    const html = [
      `<style>@font-face{font-family:"A";src:url("data:font/woff2;base64,${data}")}`,
      `b{background:url(data:image/png;base64,${data});color:#111928}i{mask:url("${svg}")}</style>`,
      `<img src='DATA:image/png;base64,${data}' alt="A car &amp; a van"><ul>${rows.join('')}</ul>`,
      `<p>${'some words of text '.repeat(200)}</p>`,
    ].join('');
    const dir = product({ ...WHOLE, 'list.html': html });
    const { code, out, err } = await run(dir);
    assert.equal(code, 0, err);
    const copy = readFileSync(join(JSON.parse(out).folder, 'spec/design/list.html'), 'utf8');
    assert.ok(!copy.includes('AbC+') && !copy.includes('<g>'), 'no data is left');
    assert.equal(copy.match(/data:left-out/gi)?.length, 4);
    assert.ok(copy.length < 30_000, `${copy.length}`);
    for (const line of copy.split('\n')) assert.ok(line.length <= 500, line.slice(0, 80));
    // All else is there, in its order.
    const bare = (/** @type {string} */ text) => text.replace(/\s+/g, '');
    const expected = html
      .replaceAll(svg, 'data:left-out')
      .replace(/data:(?:font|image)\/\w+;base64,[\w+/]+/gi, 'data:left-out');
    assert.equal(bare(copy), bare(expected));
    assert.ok(copy.includes('A car &amp; a van') && copy.includes('#111928'));
    const original = spawnSync('git', ['show', 'work:spec/design/list.html'], { cwd: dir });
    assert.equal(original.stdout.toString(), html, 'the page itself is as it was');
  });

  it('with --here copies the design of this folder, also before it has pictures', async () => {
    const dir = product({});
    const folder = join(dir, 'spec', 'design');
    mkdirSync(folder, { recursive: true });
    for (const name of ['screens.json', 'list.html', 'list.failed.html'])
      writeFileSync(join(folder, name), WHOLE[name]);
    const { code, out, err } = await run(dir, '--here');
    assert.equal(code, 0, err);
    const copied = JSON.parse(out).folder;
    assert.equal(readFileSync(join(copied, 'spec/design/list.html'), 'utf8'), WHOLE['list.html']);
    rmSync(join(folder, 'list.html'));
    assert.match((await run(dir, '--here')).err, /list\.html is missing/);
    rmSync(folder, { recursive: true });
    const none = await run(dir, '--here');
    assert.deepEqual([none.code, none.out], [1, '']);
    assert.match(none.err, /no spec\/design\/ here/);
    assert.equal((await run(dir, '--there')).code, 2);
  });

  it('tells no design from one that cannot be read', async () => {
    const without = (/** @type {string} */ name) =>
      Object.fromEntries(Object.entries(WHOLE).filter(([file]) => file !== name));
    for (const [files, why] of /** @type {[Record<string, string | Buffer>, RegExp][]} */ ([
      [{}, /develop has no spec\/design\//],
      [without('screens.json'), /screens\.json can't be read: it isn't there/],
      [{ ...WHOLE, 'screens.json': '{' }, /screens\.json can't be read/],
      [{ ...WHOLE, 'screens.json': '{"screens":[]}' }, /it has no screen/],
      [
        {
          ...WHOLE,
          'screens.json': JSON.stringify({ screens: [...SCREENS.screens, ...SCREENS.screens] }),
        },
        /two screens have the id "list"/,
      ],
      [without('list.dark.png'), /list\.dark\.png is missing, and is list's/],
    ])) {
      const { code, out, err } = await run(product(files));
      assert.deepEqual([code, out], [1, ''], err);
      assert.match(err, why);
    }
  });
});

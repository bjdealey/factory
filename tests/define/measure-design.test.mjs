// @ts-check
// Cycle 5, R1.8: measure-design.mjs against pictures that the test draws, with a pretend Playwright that reads them.
// tests/ship-extension/flows.test.mjs reads PNG, JPEG and WebP in a real browser.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isMatch } from '../../plugins/factory/scripts/lib/design.mjs';
import { findInk } from '../../plugins/factory/scripts/measure-design.mjs';

const CLI = fileURLToPath(
  new URL('../../plugins/factory/scripts/measure-design.mjs', import.meta.url),
);

/** @typedef {[number, number, number, number, string]} Mark  x, y, width and height in CSS pixels, and a colour */

/**
 * A picture as the pretend browser reads it: a white screen with these marks, each at least as big as its pixels.
 * @param {number} scale @param {Mark[]} marks @param {number} [width] @param {number} [height]
 */
function draw(scale, marks, width = 200, height = 400) {
  const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
  const pixels = Buffer.alloc(w * h * 4, 255);
  for (const [x, y, wide, high, colour] of marks) {
    const rgb = Buffer.from(`${colour.slice(1)}ff`, 'hex');
    for (let row = Math.round(y * scale); row < Math.min(h, Math.round((y + high) * scale)); row++)
      for (let at = Math.round(x * scale); at < Math.min(w, Math.round((x + wide) * scale)); at++)
        rgb.copy(pixels, (row * w + at) * 4);
  }
  return JSON.stringify({ width: w, height: h, pixels: pixels.toString('base64') });
}

/** It "decodes" what `draw` made, and can't read anything else. */
const PLAYWRIGHT = `exports.chromium = { launch: async () => {
  if (process.env.NO_BROWSER) throw new Error("Executable doesn't exist at /none");
  return {
    close: async () => {},
    newPage: async (picture) => ({ evaluate: async (_, asked) => {
      if (typeof asked === 'string') {
        try { picture = JSON.parse(Buffer.from(asked, 'base64').toString()); } catch { return null; }
        return { width: picture.width, height: picture.height };
      }
      const [x, y, w, h] = asked;
      const all = Buffer.from(picture.pixels, 'base64');
      const rows = [];
      for (let row = y; row < y + h; row++)
        rows.push(all.subarray((row * picture.width + x) * 4, (row * picture.width + x + w) * 4));
      return Buffer.concat(rows).toString('base64');
    } }),
  };
} };`;

/** Twenty rows of text, 20 apart. Each part's box has room on every side. */
const ROWS = Array.from({ length: 20 }, (_, i) => i * 20);
const MARKS = ROWS.map((y) => /** @type {Mark} */ ([16, y + 6, 80, 8, '#111928']));
const PARTS = ROWS.map((y, i) => ({ name: `row ${i + 1}`, box: [8, y, 150, 20] }));
/** The first `count` rows, each moved or sized by these. @param {number} count @param {number[]} by */
const changed = (count, [x = 0, y = 0, width = 0, height = 0]) =>
  MARKS.map((m, i) =>
    i < count ? /** @type {Mark} */ ([m[0] + x, m[1] + y, m[2] + width, m[3] + height, m[4]]) : m,
  );

describe('measure-design.mjs', () => {
  let dir = '';
  const at = (/** @type {string} */ name) => join(dir, name);
  const write = (/** @type {string} */ name, /** @type {string} */ text) => {
    mkdirSync(dirname(at(name)), { recursive: true });
    writeFileSync(at(name), text);
  };
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'factory measure-'));
    write('node_modules/@playwright/test/index.js', PLAYWRIGHT);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  /** @param {string[]} args @param {Record<string, string>} [env] */
  const cli = (args, env = {}) => {
    const out = spawnSync(process.execPath, [CLI, ...args], {
      ...{ cwd: dir, encoding: 'utf8' },
      env: { ...process.env, NODE_PATH: '', PLAYWRIGHT_BROWSERS_PATH: '', ...env },
    });
    return {
      ...{ status: out.status, stderr: out.stderr },
      json: out.stdout ? JSON.parse(out.stdout) : null,
    };
  };
  const options = (/** @type {unknown} */ parts, reference = '3', rebuild = '2') => [
    ...['--reference', 'reference.webp', '--reference-scale', reference],
    ...['--rebuild', 'rebuild.png', '--rebuild-scale', rebuild],
    ...['--parts', typeof parts === 'string' ? parts : JSON.stringify(parts)],
  ];
  /** @param {Mark[]} rebuild @param {unknown} [parts] @param {Mark[]} [reference] */
  const measure = (rebuild, parts = PARTS, reference = MARKS) => {
    write('reference.webp', draw(3, reference));
    write('rebuild.png', draw(2, rebuild));
    return cli(options(parts));
  };

  it('passes a rebuild that matches, at another scale', () => {
    const { status, json, stderr } = measure(MARKS);
    assert.equal(status, 0, stderr);
    assert.deepEqual(json, { ok: true, parts: 20, within: 20, limit: 2, off: [] });
    // What the session writes down, in CSS pixels, with the colours.
    assert.match(
      stderr,
      /^row 2: left 16, top 26, width 80, height 8, #111928 on #ffffff \| rebuild: left 16, top 26, /m,
    );
  });

  it('takes 2 pixels off, and refuses 3 in more than 15% of the parts', () => {
    for (const by of [[2], [0, 2], [0, 0, 0, 2], [-2, -2]]) {
      const { status, json } = measure(changed(20, by));
      assert.deepEqual([status, json.within], [0, 20], String(by));
    }
    for (const [by, off] of /** @type {[number[], object][]} */ ([
      [[3], { left: 3, top: 0, width: 0, height: 0 }],
      [[0, -3], { left: 0, top: -3, width: 0, height: 0 }],
      [[0, 0, 0, 3], { left: 0, top: 0, width: 0, height: 3 }],
    ])) {
      const fine = measure(changed(3, by));
      assert.deepEqual([fine.status, fine.json.ok, fine.json.within], [0, true, 17]);
      assert.deepEqual(fine.json.off[0], { name: 'row 1', ...off });
      const bad = measure(changed(4, by));
      assert.deepEqual([bad.status, bad.json.ok, bad.json.within], [1, false, 16]);
      assert.equal(bad.json.off.length, 4);
    }
  });

  it('says how wide a part is, and never counts it', () => {
    const { status, json, stderr } = measure(changed(20, [0, 0, 30]));
    assert.deepEqual([status, json.within], [0, 20]);
    assert.match(
      stderr,
      /^row 1: .* rebuild: .*width 110.* off: left 0, top 0, width 30, height 0$/m,
    );
  });

  it('refuses too few parts, however well they match', () => {
    const few = measure(MARKS, PARTS.slice(0, 9));
    assert.deepEqual([few.status, few.json.ok, few.json.within], [1, false, 9]);
    assert.match(few.stderr, /at least 10 parts/);
    assert.equal(measure(MARKS, PARTS.slice(0, 10)).status, 0);
  });

  it("exits 4 for a part with nothing in it, and for a picture that can't be read", () => {
    for (const [rebuild, reference] of [
      [MARKS.slice(1), MARKS],
      [MARKS, MARKS.slice(1)],
    ]) {
      const empty = measure(rebuild, PARTS, reference);
      assert.deepEqual([empty.status, empty.json], [4, null]);
      assert.match(empty.stderr, /"row 1" has nothing in it in the re(?:build|ference)/);
    }
    const outside = measure(MARKS, [...PARTS, { name: 'below', box: [0, 900, 50, 50] }]);
    assert.equal(outside.status, 4);
    assert.match(outside.stderr, /"below" has nothing in it/);

    measure(MARKS);
    write('rebuild.png', 'no picture');
    const broken = cli(options(PARTS));
    assert.deepEqual([broken.status, broken.json], [4, null]);
    assert.match(broken.stderr, /rebuild\.png can't be read/);
    rmSync(at('reference.webp'));
    const missing = cli(options(PARTS));
    assert.equal(missing.status, 4);
    assert.match(missing.stderr, /reference\.webp can't be read/);
  });

  it('never calls a part within when its box cuts it off', () => {
    // Both touch the box's edge, so both would seem to start and end at the same place.
    const tight = PARTS.map((p, i) => (i < 4 ? { ...p, box: [8, i * 20 + 9, 150, 11] } : p));
    const { status, json } = measure(changed(4, [0, -3]), tight);
    assert.deepEqual([status, json.within], [1, 16]);
    assert.match(json.off[0].why, /reaches the edge of its box/);
    // What ends where the picture ends isn't cut off, and a card's box may stop before its text.
    const bars = ROWS.map((y) => /** @type {Mark} */ ([0, y + 6, 200, 8, '#eef2f7']));
    const wide = PARTS.map((p) => ({ ...p, box: [0, p.box[1], 20, 20] }));
    assert.equal(measure(bars, wide, bars).status, 0);
  });

  it('never calls the reference itself a match, and measures it', () => {
    write('reference.webp', draw(3, MARKS));
    write('rebuild.png', draw(3, MARKS));
    const { status, json, stderr } = cli(options(PARTS, '3', '3'));
    assert.deepEqual([status, json.ok, json.within], [1, false, 20]);
    assert.match(stderr, /the same picture twice/);
  });

  it('never calls a copy of the reference a match, when a few of its pixels were changed', () => {
    write('reference.webp', draw(3, MARKS));
    write('rebuild.png', draw(3, [...MARKS, [190, 2, 1, 1, '#ff0000']]));
    const copy = cli(options(PARTS, '3', '3'));
    assert.deepEqual([copy.status, copy.json.ok, copy.json.within], [1, false, 20]);
    assert.match(copy.stderr, /the same picture twice/);
    // A rebuild of the same size with a few parts elsewhere isn't a copy.
    write('rebuild.png', draw(3, changed(3, [2])));
    assert.equal(cli(options(PARTS, '3', '3')).status, 0);
  });

  it('counts boxes around one thing once', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      name: `title ${i}`,
      // Some end before the title does: its width isn't judged, so that is no other part.
      box: [8 + i / 100, 0, i % 2 ? 150 : 40 + i, 20],
    }));
    const { status, json, stderr } = measure(MARKS, many);
    assert.deepEqual([status, json.ok, json.parts, json.within], [1, false, 1, 1]);
    assert.match(stderr, /"title 1" is the same part as "title 0", and counts once/);
    assert.match(stderr, /at least 10 parts/);
  });

  it('says to move the rebuild, and not the box, when only the rebuild is cut off', () => {
    const { json } = measure(changed(1, [0, 7]));
    assert.match(json.off[0].why, /^in the rebuild .*Move it in the rebuild, and leave the box/);
    assert.doesNotMatch(json.off[0].why, /Give it a box/);
  });

  it("says what is true of a picture that the browser can't open", () => {
    measure(MARKS);
    for (const start of ['\x89PNG\r\n\x1a\n', '\xff\xd8\xff\xe0', 'RIFF\x00\x00\x00\x00WEBP']) {
      writeFileSync(at('rebuild.png'), Buffer.from(`${start} and more`, 'latin1'));
      const { status, stderr } = cli(options(PARTS));
      assert.equal(status, 4);
      assert.match(stderr, /rebuild\.png can't be read: .*this large, or it is damaged/);
      assert.doesNotMatch(stderr, /isn't a PNG/);
    }
  });

  it('takes the parts from a file too', () => {
    measure(MARKS);
    write('parts.json', JSON.stringify(PARTS));
    assert.equal(cli(options('parts.json')).status, 0);
  });

  it('refuses bad usage', () => {
    measure(MARKS);
    const [part] = PARTS;
    for (const args of [
      [],
      ['--other'],
      options(PARTS).slice(2),
      options(PARTS, '0'),
      options(PARTS, '3', 'x'),
      options('{'),
      options('no-such.json'),
      options([]),
      options([{ box: [0, 0, 1, 1] }]),
      options([{ name: 'a', box: [0, 0, 1] }]),
      options([{ name: 'a', box: [0, 0, 0, 5] }]),
      options([{ name: 'a', box: [-1, 0, 5, 5] }]),
      // One part counts once.
      options([part, { ...part, box: [0, 0, 9, 9] }]),
      options([part, { ...part, name: 'again' }]),
    ]) {
      const { status, json, stderr } = cli(args);
      assert.deepEqual([status, json], [2, null], args.join(' '));
      assert.match(stderr, /usage: node measure-design\.mjs/);
    }
  });

  it('exits 3 without a browser, and names the command that puts one there', () => {
    measure(MARKS);
    const { status, json, stderr } = cli(options(PARTS), { NO_BROWSER: '1' });
    assert.deepEqual([status, json], [3, null]);
    assert.match(stderr, /browsers\.mjs" --install "/);
  });

  it('calls a match what check-design.mjs calls one', () => {
    const { json } = measure(changed(3, [3]));
    assert.equal(isMatch(json), true);
    assert.equal(isMatch({ ...json, within: 16 }), false);
    assert.equal(isMatch(measure(changed(4, [3])).json), false);
    const source = readFileSync(CLI, 'utf8');
    assert.doesNotMatch(source, /0?\.85|85%/, 'the numbers are only in lib/design.mjs');
  });
});

describe('what counts as a part', () => {
  /** A strip, one pixel high. @param {number[]} greys */
  const strip = (...greys) => ({
    ...{ width: greys.length, height: 1 },
    pixels: Buffer.from(greys.flatMap((g) => [g, g, g, 255])),
  });
  const columns = (/** @type {number[]} */ ...greys) => {
    const ink = findInk(strip(...greys));
    return ink && [ink.left, ink.right];
  };

  it('finds pale text and the palest card, and not the noise of a lossy picture', () => {
    assert.deepEqual(columns(255, 255, 209, 209, 255), [2, 4]);
    assert.deepEqual(columns(255, 249, 249, 249, 255), [1, 4]);
    assert.equal(columns(255, 252, 254, 251, 255), null);
    // Beside dark text a JPEG has specks that are darker than a pale card.
    assert.deepEqual(columns(255, 235, 17, 17, 240, 255), [2, 4]);
  });

  it('counts an edge that is mostly background as background', () => {
    assert.deepEqual(columns(255, 230, 0, 0, 120, 255), [2, 5]);
  });

  it("gives a text's own colour, and not that of a letter's edge", () => {
    const text = [[33, 19, 0], ...Array(6).fill([17, 24, 39]), [16, 24, 39], [140, 150, 160]];
    const pixels = Buffer.from([[255, 255, 255], ...text].flatMap((c) => [...c, 255]));
    assert.equal(findInk({ width: 10, height: 1, pixels })?.colour, '#111827');
  });

  it('finds a colour that is as light as what is behind it', () => {
    const pixels = Buffer.from([0, 128, 0, 255, 219, 0, 0, 255]);
    assert.deepEqual(findInk({ width: 2, height: 1, pixels })?.colour, '#db0000');
  });
});

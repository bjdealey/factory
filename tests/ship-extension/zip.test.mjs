// @ts-check
// Cycle 4, R4: zip.mjs packs one folder, with the same bytes on every system, and another program can unpack it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';

const ZIP = join(TEMPLATES_DIR, 'extension', 'apps', 'extension', 'scripts', 'zip.mjs');
const FILES = /** @type {Record<string, string | Buffer>} */ ({
  'worker.js': 'self;\n',
  'manifest.json': '{"manifest_version":3}\r\n',
  'icons/ünï 128.png': Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]),
  'Z.txt': '',
  'icons/a.txt': 'a',
});

describe('zip.mjs', () => {
  let dir = '';
  let built = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'factory-zip-'));
    built = join(dir, 'dist');
    mkdirSync(join(dir, 'apps', 'extension', 'scripts'), { recursive: true });
    copyFileSync(ZIP, join(dir, 'apps', 'extension', 'scripts', 'zip.mjs'));
    pkg({ name: 'car-helper', version: '1.2.3' });
    write(Object.keys(FILES));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const pkg = (/** @type {unknown} */ value) =>
    writeFileSync(join(dir, 'package.json'), JSON.stringify(value));
  const write = (/** @type {string[]} */ names) => {
    mkdirSync(join(built, 'icons'), { recursive: true });
    for (const name of names) writeFileSync(join(built, name), FILES[name]);
  };
  const run = (args = [built, join(dir, 'out')]) => {
    const script = join(dir, 'apps', 'extension', 'scripts', 'zip.mjs');
    return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  };

  it('gives the same bytes for the same files, whatever their dates and the order they were made in', () => {
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    const file = join(dir, 'out', 'car-helper-v1.2.3.zip');
    const bytes = readFileSync(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.deepEqual(JSON.parse(first.stdout), {
      zip: 'car-helper-v1.2.3.zip',
      sha256,
      folder: 'car-helper',
    });
    assert.equal(readFileSync(`${file}.sha256`, 'utf8'), `${sha256}  car-helper-v1.2.3.zip\n`);

    rmSync(built, { recursive: true });
    write(Object.keys(FILES).reverse());
    utimesSync(join(built, 'worker.js'), 1e9, 1e9);
    run();
    assert.ok(readFileSync(file).equals(bytes));
    // Written down, so that Linux and Windows are held to the same one.
    assert.equal(sha256, '5822ced22c1bf3bdbbf88824169b5a4d4529433dcf2fad0acac48e3f4d5745b1');
  });

  it('unpacks to one folder without the version, with the same files', () => {
    run();
    const to = join(dir, 'to');
    mkdirSync(to);
    const file = join(dir, 'out', 'car-helper-v1.2.3.zip');
    // Another program each: a reader of our own could share a mistake.
    const out =
      process.platform === 'win32'
        ? spawnSync(join(process.env.SystemRoot ?? '', 'System32', 'tar.exe'), [
            '-xf',
            file,
            '-C',
            to,
          ])
        : spawnSync('unzip', ['-q', file, '-d', to]);
    assert.equal(out.status, 0, String(out.stderr ?? out.error));
    assert.deepEqual(readdirSync(to), ['car-helper']);
    const found = readdirSync(join(to, 'car-helper'), { recursive: true, withFileTypes: true });
    assert.equal(found.filter((entry) => entry.isFile()).length, Object.keys(FILES).length);
    for (const [name, data] of Object.entries(FILES))
      assert.ok(readFileSync(join(to, 'car-helper', name)).equals(Buffer.from(data)), name);
  });

  it('refuses what is no build, a name that is no folder, and bad usage', () => {
    for (const [value, why] of /** @type {[unknown, RegExp][]} */ ([
      [{ name: '../x', version: '1.0.0' }, /can't name a folder/],
      [{ name: 'x', version: '1.0' }, /isn't x\.y\.z/],
    ])) {
      pkg(value);
      const out = run();
      assert.equal(out.status, 1);
      assert.match(out.stderr, why);
    }
    pkg({ name: 'x', version: '1.0.0' });
    rmSync(join(built, 'manifest.json'));
    assert.match(run().stderr, /build the extension first/);
    assert.equal(run([built]).status, 2);
  });

  it('refuses a link', (t) => {
    try {
      symlinkSync(join(dir, 'package.json'), join(built, 'link.json'));
    } catch {
      return t.skip("this account can't make links");
    }
    const out = run();
    assert.equal(out.status, 1);
    assert.match(out.stderr, /link\.json isn't a plain file/);
  });
});

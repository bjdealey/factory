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
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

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

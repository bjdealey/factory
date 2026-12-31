// @ts-check
// Cycle 4, R4: release.yml, run from the merge commit to the published release, with a stand-in product and GitHub.
// The last test does it with a real product and Chromium, only with FACTORY_TEST_TOOLCHAIN=1.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PAGE, world } from './release-harness.mjs';

const RENDER = fileURLToPath(new URL('../../scripts/render-product.mjs', import.meta.url));
/** @typedef {Awaited<ReturnType<typeof world>>} World */

/** The files in a stored zip, read from its list at the end. @param {Buffer} zip */
function entries(zip) {
  /** @type {Record<string, Buffer>} */
  const found = {};
  let at = zip.readUInt32LE(zip.length - 6);
  for (let n = zip.readUInt16LE(zip.length - 12); n > 0; n -= 1) {
    const size = zip.readUInt32LE(at + 24);
    const length = zip.readUInt16LE(at + 28);
    const start = zip.readUInt32LE(at + 42) + 30 + length;
    found[zip.toString('utf8', at + 46, at + 46 + length)] = zip.subarray(start, start + size);
    at += 46 + length;
  }
  return found;
}
/** The published zip holds exactly the files that were unpacked and tried. @param {World} w @param {string} name */
function holdsWhatWasTried(w, name) {
  const zip = w.mine()[0].assets.find((a) => a.name.endsWith('.zip'))?.data ?? Buffer.alloc(0);
  const files = entries(zip);
  const folder = join(w.temp, 'unpacked');
  const tried = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  assert.equal(Object.keys(files).length, tried.length);
  assert.ok(Object.keys(files).every((file) => file.startsWith(`${name}/`)));
  for (const [file, data] of Object.entries(files))
    assert.ok(readFileSync(join(folder, file)).equals(data), file);
  const sums = w
    .mine()[0]
    .assets.find((a) => a.name.endsWith('.sha256'))
    ?.data.toString();
  assert.equal(sums, `${createHash('sha256').update(zip).digest('hex')}  ${name}-v1.1.0.zip\n`);
}

describe("an extension's release", () => {
  /** @type {World[]} */
  const open = [];
  afterEach(() => open.splice(0).forEach((w) => w.close()));
  /** @param {Parameters<typeof world>[0]} [options] */
  const start = async (options) => {
    const w = await world(options);
    open.push(w);
    return w;
  };

  it('publishes the zip that was unpacked, checked and tried', async () => {
    const w = await start();
    const out = await w.run();
    assert.ok(out.ok, out.log);
    const [release, ...more] = w.mine();
    assert.equal(more.length, 0);
    assert.equal(release.draft, false);
    assert.equal(w.state.tags['v1.1.0'], w.sha());
    assert.deepEqual(release.assets.map((a) => a.name).sort(), [
      'demo-v1.1.0.zip',
      'demo-v1.1.0.zip.sha256',
    ]);
    holdsWhatWasTried(w, 'demo');
    const unpacked = `${w.temp}/unpacked/demo`;
    assert.deepEqual(out.fakes, [
      'pnpm install --frozen-lockfile',
      'pnpm --filter ./apps/extension exec playwright install --with-deps --no-shell chromium',
      `check ${unpacked}`,
      `pnpm --filter ./apps/extension exec playwright test --grep @smoke in ${unpacked}`,
    ]);
  });

  it('is a draft with no tag until everything has been compared', async () => {
    const w = await start();
    await w.run();
    const calls = w.state.calls;
    const at = (/** @type {RegExp} */ what) => calls.findIndex((call) => what.test(call));
    const last = calls.findLastIndex((call) => /^GET releases\/assets\//.test(call));
    assert.ok(at(/^POST releases$/) < at(/^POST releases\/\d+\/assets/));
    assert.ok(
      at(/^POST releases\/\d+\/assets/) < last && last < at(/^PATCH releases\//),
      calls.join('\n'),
    );
  });

  it('starts its notes with how to install and update, then the access that is new', async () => {
    const sites = ['https://www.example.com/*', 'https://*.example.org/*'];
    const w = await start({ now: { sites, permissions: ['storage', 'alarms'] } });
    await w.run();
    const { body } = w.mine()[0];
    assert.match(
      body,
      /^## Install\n\n1\. Download `demo-v1\.1\.0\.zip`[^]*\n## Update\n[^]*choose Reload[^]*\n## New access since v1\.0\.0\n/,
    );
    const access = body.split('## New access since v1.0.0\n')[1];
    assert.match(
      access,
      /^\n- Sites: `https:\/\/\*\.example\.org\/\*`\n- Permissions: `alarms`\n\n## What's new\n\nCars can be hidden\.\n$/,
    );
  });

  it('says when no access is new, also for a hotfix, and lists all of it for a first release', async () => {
    const same = await start();
    await same.run();
    assert.match(same.mine()[0].body, /## New access since v1\.0\.0\n\nNothing: the same/);
    same.merge('1.1.1', { permissions: ['storage', 'alarms'] });
    same.git('tag', 'v1.1.0', 'HEAD~1');
    assert.ok((await same.run()).ok);
    assert.match(
      same.mine('v1.1.1')[0].body,
      /## New access since v1\.1\.0\n\n- Permissions: `alarms`\n/,
    );

    const first = await start({ before: null });
    await first.run();
    assert.match(
      first.mine()[0].body,
      /## What it can reach\n\n- Sites: `https:\/\/www\.example\.com\/\*`\n- Permissions: `storage`\n/,
    );
  });

  it("lists all access when the previous settings can't be read, and releases without the PR's text", async () => {
    const w = await start({ before: { sites: 'broken' } });
    w.state.fail['/pulls'] = 500;
    assert.ok((await w.run()).ok);
    const { body } = w.mine()[0];
    assert.match(body, /v1\.0\.0's settings can't be read, so this is all of it\)\n\n- Sites: /);
    assert.doesNotMatch(body, /What's new/);
  });

  it('releases nothing at version 0.0.0, and refuses a run started by hand', async () => {
    const early = await start({ before: null, version: '0.0.0' });
    const out = await early.run();
    assert.ok(out.ok, out.log);
    assert.deepEqual([out.ran, early.state.releases], [['plan'], []]);

    const w = await start();
    for (const [ref, link] of [
      ['v1.0.0', `${PAGE}/releases/tag/v1.0.0`],
      ['v1.0.0/x"$(id)', `${PAGE}/releases`],
    ]) {
      const { ran, errors } = await w.run({ ref });
      assert.deepEqual(ran, ['by-hand']);
      assert.ok(errors[0].endsWith(`install it from ${link}`), errors[0]);
    }
    assert.equal(w.state.calls.length, 0);
  });
});

describe(
  'the release of a real product',
  { skip: process.env.FACTORY_TEST_TOOLCHAIN !== '1' },
  () => {
    it('publishes the zip whose files passed the check and the main flows', async () => {
      const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'factory-release-real-')));
      /** @type {World | undefined} */
      let w;
      try {
        const sh = (/** @type {string} */ command) => {
          const r = spawnSync(command, {
            cwd: dir,
            shell: true,
            encoding: 'utf8',
            timeout: 300_000,
          });
          assert.equal(r.status, 0, `${command}\n${r.stdout}\n${r.stderr}`);
        };
        const out = spawnSync(process.execPath, [RENDER, 'extension', dir], { encoding: 'utf8' });
        assert.equal(out.status, 0, out.stderr);
        sh('git init -q -b main');
        // A product has its lockfile committed.
        sh('pnpm install --no-frozen-lockfile');
        w = await world({ product: dir, before: null });
        const { name } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        const good = await w.run();
        assert.ok(good.ok, good.log);
        assert.match(good.log, /2 passed/);
        holdsWhatWasTried(w, name);

        // A main flow that fails.
        const text = readFileSync(join(dir, 'apps', 'extension', 'src', 'worker.ts'), 'utf8');
        writeFileSync(
          join(dir, 'apps', 'extension', 'src', 'worker.ts'),
          `${text}\nPromise.reject(new Error('late'));\n`,
        );
        w.merge('1.2.0');
        const bad = await w.run();
        assert.deepEqual(bad.failed, ['release-extension'], bad.log);
        assert.equal(bad.ran.filter((id) => id !== 'report').at(-1), 'smoke', bad.log);
        assert.deepEqual([w.mine('v1.2.0'), w.state.tags['v1.2.0']], [[], undefined]);
      } finally {
        w?.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      }
    });
  },
);

// @ts-check
// app-pictures.mjs: the screenshots of an app's preview run, or why there are none.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../../plugins/factory/scripts/app-pictures.mjs', import.meta.url),
);
const dir = mkdtempSync(join(tmpdir(), 'factory-app-pictures-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

// A gh that has Android's pictures, and for iOS does what it's told to.
const GH = join(dir, 'gh.mjs');
writeFileSync(
  GH,
  `import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const of = (flag) => args[args.indexOf(flag) + 1];
if (args.slice(0, 3).join(' ') !== 'run download 7' || of('--repo') !== 'o/r') process.exit(9);
if (of('--name') === 'preview-ios' && process.env.IOS) {
  process.stderr.write(process.env.IOS + '\\nmore\\n');
  process.exit(1);
}
const to = of('--dir');
if (existsSync(to)) process.exit(8);
mkdirSync(to + '/home', { recursive: true });
writeFileSync(to + '/home/maestro.log', '');
if (!(of('--name') === 'preview-ios' && process.env.BARE)) writeFileSync(to + '/home/list.in-use.png', 'x');
`,
);

/** @param {string[]} args @param {Record<string, string>} [env] */
const run = (args, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...{ FACTORY_DIR: join(dir, '.factory'), FACTORY_GH_BIN: GH, FACTORY_GH_REST: '0', ...env },
    },
  });
const BOTH = ['--repo', 'o/r', '--run', '7', '--platform', 'android', '--platform', 'ios'];

describe('app-pictures.mjs', () => {
  it('lists the screenshots of each platform, also when it runs again', () => {
    for (let time = 1; time <= 2; time += 1) {
      const out = run(BOTH);
      assert.equal(out.status, 0, out.stdout + out.stderr);
      const { ok, pictures, problems } = JSON.parse(out.stdout);
      assert.deepEqual([ok, problems], [true, []]);
      assert.deepEqual(
        pictures.map((/** @type {any} */ p) => p.platform),
        ['android', 'ios'],
      );
      for (const { file } of pictures) {
        assert.match(file, /\/app-pictures\/7\/(?:android|ios)\/home\/list\.in-use\.png$/);
        assert.equal(readFileSync(file, 'utf8'), 'x');
      }
    }
  });

  it("says which platform's can't be read and why, and keeps the other's", () => {
    for (const [env, why] of /** @type {[Record<string, string>, RegExp][]} */ ([
      [{ IOS: 'no valid artifacts found' }, /^the screenshots of ios can't be read: no valid/],
      [{ BARE: '1' }, /ios can't be read: its flows took no screenshot$/],
    ])) {
      const out = run(BOTH, env);
      assert.equal(out.status, 1, out.stderr);
      const { ok, pictures, problems } = JSON.parse(out.stdout);
      assert.deepEqual([ok, pictures.length, problems.length], [false, 1, 1]);
      assert.match(problems[0], why);
    }
    const signed = {
      IOS: 'Get "https://x.blob.core.windows.net/a.zip?sig=SECRET": EOF, from HTTP://y.test/b?sig=SECRET',
    };
    const said = JSON.parse(run(BOTH, signed).stdout).problems[0];
    assert.doesNotMatch(said, /SECRET|blob|:\/\//);
    assert.match(said, /Get "an address": EOF/);
    const cloud = { IOS: 'HTTP 403: not permitted through this proxy', FACTORY_GH_REST: '1' };
    const { problems } = JSON.parse(run(BOTH, cloud).stdout);
    assert.match(problems[0], /ios can't be read: GitHub refuses `gh run download` to a cloud/);
  });

  it('takes nothing but a repo, a run and its platforms', () => {
    for (const args of [[], BOTH.slice(0, 4), [...BOTH, '--platform', '../x'], [...BOTH, 'x']])
      assert.equal(run(args).status, 2, args.join(' '));
    assert.equal(run(['--repo', 'o/r', '--run', '7/..', '--platform', 'ios']).status, 2);
  });
});

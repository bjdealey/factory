// @ts-check
// Cycle 4, R3: preview-extension.mjs says ready only for a commit that was built, checked and started, and
// deletes only its own worktrees. pnpm, Playwright and the product's scripts are stand-ins here. The last test
// runs it on a rendered product, only with FACTORY_TEST_TOOLCHAIN=1.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const url = (/** @type {string} */ path) => fileURLToPath(new URL(path, import.meta.url));
const CLI = url('../../plugins/factory/scripts/preview-extension.mjs');
const RENDER = url('../../scripts/render-product.mjs');

/** Installs a Playwright whose browser does what FAKE_BROWSER says. */
const PNPM = `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
appendFileSync(process.env.FAKE_LOG, 'pnpm ' + process.argv.slice(2).join(' ') + '\\n');
if (process.env.FAKE_INSTALL === 'fails') { console.error('no such lockfile'); process.exit(1); }
const at = 'apps/extension/node_modules/@playwright/test';
mkdirSync(at, { recursive: true });
writeFileSync(at + '/index.js', \`const how = process.env.FAKE_BROWSER;
const inCloud = process.env.CLAUDE_CODE_REMOTE === 'true';
exports.chromium = { launch: async ({ channel } = {}) => {
  if (channel !== 'chromium' || how === 'missing') throw new Error('no such channel ' + channel);
  return { close: async () => {} };
}, launchPersistentContext: async () => {
  if (inCloud && process.env.PLAYWRIGHT_BROWSERS_PATH !== process.env.FAKE_BROWSERS) throw new Error('not from there');
  if (how === 'missing') throw new Error("Executable doesn't exist at /x/chrome");
  const worker = { url: () => 'chrome-extension://a/worker.js',
    evaluate: async () => (how === 'throws' ? ['uncaught Error: broken'] : []) };
  return { serviceWorkers: () => (how === 'no-worker' ? [] : [worker]),
    waitForEvent: async () => { throw new Error('timeout'); }, close: async () => {} };
} };\`);
`;
const BUILD = `import { mkdirSync, writeFileSync } from 'node:fs';
if (process.env.FAKE_BUILD === 'fails') { console.error('content.ts is broken'); process.exit(1); }
const dist = new URL('../dist/', import.meta.url);
mkdirSync(dist, { recursive: true });
writeFileSync(new URL('sha', dist), process.env.FAKE_BUILD ?? process.env.FACTORY_SHA);
`;
const CHECK = `import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const [dist, , sha] = process.argv.slice(2);
const built = readFileSync(join(dist, 'sha'), 'utf8');
const problems = built === sha ? [] : [{ rule: 'sha', detail: 'built from ' + built }];
if (process.env.FAKE_CHECK === 'crashes') throw new Error('crashed');
console.log(JSON.stringify({ ok: !problems.length, problems }));
process.exitCode = problems.length;
`;

describe('preview-extension.mjs', () => {
  let box = '';
  let repo = '';
  let first = '';
  let second = '';
  const log = () => join(box, 'log');
  /** @param {string[]} args @param {string} [cwd] */
  const git = (args, cwd = repo) => {
    const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
    const r = spawnSync('git', [...who, ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}\n${r.stderr}`);
    return r.stdout.trim();
  };
  /** @param {string} file @param {string} text */
  const put = (file, text) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  const at = (/** @type {string} */ sha) => join(repo, '.factory', 'preview', sha);
  /** @param {string[]} args @param {Record<string, string>} [env] */
  const run = (args, env = {}) => {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        ...{ CLAUDE_PROJECT_DIR: '', CLAUDE_CODE_REMOTE: '', FAKE_LOG: log() },
        ...{ FACTORY_PNPM_BIN: join(box, 'pnpm.mjs'), ...env },
      },
    });
    return { status: r.status, json: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
  };
  const state = () => [
    git(['status', '--porcelain', '--untracked-files=all']),
    git(['for-each-ref']),
    git(['rev-parse', '--abbrev-ref', 'HEAD']),
    git(['diff', '--cached']),
  ];

  before(() => {
    box = realpathSync.native(mkdtempSync(join(tmpdir(), 'factory-preview-')));
    writeFileSync(join(box, 'pnpm.mjs'), PNPM);
  });
  after(() => rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  beforeEach(() => {
    repo = mkdtempSync(join(box, 'repo-'));
    writeFileSync(log(), '');
    git(['init', '-q', '-b', 'develop']);
    put('.gitignore', 'node_modules/\ndist/\n.factory/*\n');
    put('apps/extension/scripts/build.mjs', BUILD);
    put('apps/extension/scripts/check-package.mjs', CHECK);
    git(['add', '-A']);
    git(['commit', '-qm', 'one']);
    first = git(['rev-parse', 'HEAD']);
    put('later.txt', 'x');
    git(['add', '-A']);
    git(['commit', '-qm', 'two']);
    second = git(['rev-parse', 'HEAD']);
  });

  it('is ready for a commit that was built, checked and started, and leaves the checkout alone', () => {
    put('later.txt', 'changed, and staged');
    git(['add', '-A']);
    put('mine.txt', 'not committed');
    const was = state();
    const { status, json, err } = run(['--sha', first]);
    assert.equal(status, 0, err + JSON.stringify(json));
    const { detail, dist, ...rest } = json;
    const path = `.factory/preview/${first}`;
    assert.deepEqual(rest, { kind: 'folder', url: '', path, sha: first, ready: true });
    assert.match(detail, /started in Chromium/);
    assert.ok(dist.endsWith(`${path}/apps/extension/dist`) && !dist.includes('\\'), dist);
    assert.equal(readFileSync(join(dist, 'sha'), 'utf8'), first);
    assert.ok(!existsSync(join(at(first), 'later.txt')), 'the commit, and not the checkout');
    assert.deepEqual(state(), was);
    assert.match(readFileSync(log(), 'utf8'), /^pnpm install --frozen-lockfile\n$/);
  });

  for (const [name, env, why] of /** @type {[string, Record<string, string>, RegExp][]} */ ([
    ['a failed install', { FAKE_INSTALL: 'fails' }, /pnpm install failed:\nno such lockfile/],
    ['a failed build', { FAKE_BUILD: 'fails' }, /the build failed:\ncontent\.ts is broken/],
    ['a build of another commit', { FAKE_BUILD: 'other' }, /found:\nsha: built from other/],
    [
      'a package check that crashes',
      { FAKE_CHECK: 'crashes' },
      /the package check failed: .*crashed/s,
    ],
    [
      'a missing browser',
      { FAKE_BROWSER: 'missing' },
      /isn't installed.*playwright install chromium/,
    ],
    ["a worker that doesn't start", { FAKE_BROWSER: 'no-worker' }, /started no service worker/],
    ['a worker that throws at its start', { FAKE_BROWSER: 'throws' }, /uncaught Error: broken/],
  ]))
    it(`is not ready for ${name}, and says why`, () => {
      const { status, json } = run(['--sha', second], env);
      assert.equal(status, 1);
      assert.equal(json.ready, false);
      assert.equal(json.sha, second);
      assert.match(json.detail, why);
    });

  it("takes a cloud session's one browser, by its channel", () => {
    const env = { CLAUDE_CODE_REMOTE: 'true', FAKE_BROWSERS: box, PLAYWRIGHT_BROWSERS_PATH: box };
    const good = run(['--sha', first], env);
    assert.equal(good.status, 0, JSON.stringify(good.json));
    const bad = run(['--sha', first], { ...env, FAKE_BROWSER: 'missing' });
    assert.equal(bad.status, 1);
    assert.match(bad.json.detail, /browsers: Playwright can't start Chromium here/);
  });

  it('leaves a locked preview alone, and still checks another commit', () => {
    assert.equal(run(['--sha', first]).status, 0);
    const work = join(at(first), 'work.txt');
    writeFileSync(work, 'mine');
    git(['worktree', 'lock', at(first)]);
    assert.equal(run(['--sha', second]).status, 0);
    const again = run(['--sha', first]);
    assert.equal(again.status, 1);
    assert.match(again.json.detail, /is locked\. Run: git worktree unlock/);
    assert.equal(readFileSync(work, 'utf8'), 'mine');
  });

  it('uses a worktree again only when nothing in it changed', () => {
    assert.equal(run(['--sha', first]).status, 0);
    const kept = join(at(first), 'node_modules', 'kept');
    mkdirSync(dirname(kept), { recursive: true });
    writeFileSync(kept, '');
    assert.equal(run(['--sha', first]).status, 0);
    assert.ok(existsSync(kept), 'used again');

    writeFileSync(join(at(first), 'apps', 'extension', 'scripts', 'build.mjs'), 'process.exit(0)');
    assert.equal(run(['--sha', first]).status, 0);
    assert.ok(!existsSync(kept), 'made again after a change');

    writeFileSync(join(at(first), 'new.txt'), '');
    assert.equal(run(['--sha', first]).status, 0);
    assert.ok(!existsSync(join(at(first), 'new.txt')), 'made again for a new file');

    git(['update-index', '--skip-worktree', '.gitignore'], at(first));
    writeFileSync(join(at(first), '.gitignore'), 'x');
    run(['--sha', first]);
    assert.notEqual(readFileSync(join(at(first), '.gitignore'), 'utf8'), 'x');

    git(['checkout', '-q', '--detach', second], at(first));
    assert.equal(run(['--sha', first]).status, 0);
    assert.equal(git(['rev-parse', 'HEAD'], at(first)), first);
  });

  it("removes other commits' previews, and nothing else", () => {
    assert.equal(run(['--sha', first]).status, 0);
    const mine = join(repo, '.factory', 'preview', 'my-worktree');
    const outside = join(box, `outside-${first}`);
    git(['worktree', 'add', '-q', '--detach', mine, first]);
    git(['worktree', 'add', '-q', '--detach', outside, first]);
    const folder = at('f'.repeat(40));
    mkdirSync(folder);
    writeFileSync(join(folder, 'notes.txt'), 'mine');

    assert.equal(run(['--sha', second, '--keep']).status, 0);
    assert.ok(existsSync(at(first)), 'kept');
    assert.equal(run(['--sha', second]).status, 0);
    assert.ok(!existsSync(at(first)));
    const list = git(['worktree', 'list']);
    assert.ok(!list.includes(`preview/${first}`), list);
    for (const path of [mine, outside, folder]) assert.ok(existsSync(path), path);
    assert.match(list, /my-worktree/);
    git(['worktree', 'remove', '--force', outside]);
  });

  it("leaves a folder that it didn't make where its worktree would go, and isn't ready", () => {
    mkdirSync(at(first), { recursive: true });
    writeFileSync(join(at(first), 'notes.txt'), 'mine');
    const { status, json } = run(['--sha', first]);
    assert.equal(status, 1);
    assert.match(json.detail, /Move it away first/);
    assert.equal(readFileSync(join(at(first), 'notes.txt'), 'utf8'), 'mine');
  });

  it('exits 2 for bad usage and for a commit that is not there', () => {
    for (const args of [
      [],
      ['--sha', 'develop'],
      ['--sha', 'a'.repeat(40)],
      ['--sha', first, 'x'],
    ]) {
      const { status, json } = run(args);
      assert.equal(status, 2, args.join(' '));
      assert.equal(json, null);
    }
    assert.ok(!existsSync(join(repo, '.factory', 'preview')));
  });
});

describe(
  'preview of a rendered product',
  { skip: process.env.FACTORY_TEST_TOOLCHAIN !== '1' },
  () => {
    it('is ready as rendered, and not when the worker throws', () => {
      const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'factory-preview-real-')));
      try {
        /** @param {string} command */
        const sh = (command) => {
          const r = spawnSync(command, {
            cwd: dir,
            shell: true,
            encoding: 'utf8',
            timeout: 300_000,
          });
          assert.equal(r.status, 0, `${command}\n${r.stdout}\n${r.stderr}`);
          return r.stdout.trim();
        };
        const commit = () => {
          sh('git add -A');
          sh('git -c user.name=t -c user.email=t@example.com commit -qm x');
          return sh('git rev-parse HEAD');
        };
        const preview = (/** @type {string} */ sha) => {
          const env = { ...process.env, CLAUDE_PROJECT_DIR: dir, CLAUDE_CODE_REMOTE: '' };
          const args = [CLI, '--sha', sha];
          const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env });
          return { status: r.status, json: JSON.parse(r.stdout || '{}'), err: r.stderr };
        };
        const rendered = spawnSync(process.execPath, [RENDER, 'extension', dir], {
          encoding: 'utf8',
        });
        assert.equal(rendered.status, 0, rendered.stderr);
        sh('git init -q -b develop');
        sh('pnpm install --no-frozen-lockfile');
        const deps = process.platform === 'linux' && process.env.CI ? '--with-deps ' : '';
        sh(`pnpm --filter ./apps/extension exec playwright install ${deps}--no-shell chromium`);
        const sound = commit();
        const good = preview(sound);
        assert.equal(good.status, 0, good.err + JSON.stringify(good.json));
        assert.equal(sh('git status --porcelain'), '');

        const worker = join(dir, 'apps', 'extension', 'src', 'worker.ts');
        const text = readFileSync(worker, 'utf8');
        writeFileSync(worker, `${text}\nif (Date.now() > 0) throw new Error('broken at start');\n`);
        const bad = preview(commit());
        assert.equal(bad.status, 1, JSON.stringify(bad.json));
        assert.match(bad.json.detail, /broken at start/);
        assert.ok(!existsSync(join(dir, '.factory', 'preview', sound)), 'the first one is gone');
      } finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      }
    });
  },
);

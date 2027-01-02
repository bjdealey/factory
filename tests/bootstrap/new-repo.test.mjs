// @ts-check
// T25 and T26b: new-repo against stubbed gh and pnpm, with a local bare repo as the remote;
// then installing, checking and updating the guard hooks.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  GUARD_DIR,
  compareVersions,
  hooksStatus,
  installHooks,
  readVersion,
} from '../../plugins/factory/scripts/lib/hooks.mjs';

const BIN = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
const stub = (/** @type {string} */ name) => fileURLToPath(new URL(name, import.meta.url));
const LABELS = JSON.parse(
  readFileSync(
    new URL('../../plugins/factory/templates/common/labels.json', import.meta.url),
    'utf8',
  ),
);

/** A temp folder with an isolated git config, so the user's own settings can't leak in. */
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'factory-new-repo-'));
  const ghDir = join(root, 'gh');
  mkdirSync(ghDir);
  writeFileSync(join(root, 'gitconfig'), '[init]\n\tdefaultBranch = main\n');
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...process.env,
    FACTORY_GH_BIN: stub('gh-stub.mjs'),
    FACTORY_PNPM_BIN: stub('pnpm-stub.mjs'),
    GH_STUB_DIR: ghDir,
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    FACTORY_NOW: '2026-12-16T12:00:00.000Z',
  };
  delete env.FACTORY_DIR;
  /** @param {string[]} args */
  const newRepo = (args) =>
    spawnSync(process.execPath, [join(BIN, 'new-repo.mjs'), ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
  /** @param {string[]} args @param {string} cwd */
  const git = (args, cwd) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const calls = () =>
    existsSync(join(ghDir, 'calls.log'))
      ? readFileSync(join(ghDir, 'calls.log'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : [];
  return {
    root,
    ghDir,
    env,
    newRepo,
    git,
    calls,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe('new-repo', () => {
  const box = sandbox();
  const dir = join(box.root, 'demo-app');
  /** @type {import('node:child_process').SpawnSyncReturns<string>} */
  let run;
  before(() => {
    run = box.newRepo(['--name', 'demo-app', '--platforms', 'web,api', '--dir', dir]);
  });
  after(box.cleanup);

  it('succeeds and says what to run next', () => {
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /✅ tester\/demo-app is ready/);
    assert.match(run.stdout, /protect-repo\.mjs" tester\/demo-app\n/);
    assert.match(run.stdout, /Setup checklist for tester\/demo-app:\n.*develop-branch/);
    assert.match(run.stdout, /\n\nNext step(, for Claude)?: [a-z-]+.*\n {3}[^❌❓]*$/);
  });

  it('commits the rendered repo, the hooks and the lockfile, but not local state', () => {
    const tracked = box.git(['ls-files'], dir).split('\n');
    for (const f of [
      '.gitignore',
      'CLAUDE.md',
      'package.json',
      'pnpm-lock.yaml',
      '.claude/settings.json',
      '.factory/hooks/guard.mjs',
      '.factory/hooks/VERSION',
      '.github/workflows/ci.yml',
    ]) {
      assert.ok(tracked.includes(f), f);
    }
    assert.ok(!tracked.includes('.factory/ledger.json'));
    assert.ok(tracked.includes('.factory/product.json'), 'a new session can read the settings');
    const settings = readFileSync(join(dir, '.factory', 'product.json'), 'utf8');
    assert.deepEqual(JSON.parse(settings).platforms, ['web', 'api']);
    assert.deepEqual(Object.keys(JSON.parse(settings)).sort(), [
      'createdAt',
      'description',
      'factoryRepo',
      'factoryVersion',
      'name',
      'owner',
      'platforms',
      'repo',
      'title',
      'visibility',
    ]);
    assert.equal(box.git(['status', '--porcelain'], dir), '', 'nothing left uncommitted');
  });

  it('pushes main and develop at the same commit, as a no-reply author', () => {
    const remote = join(box.ghDir, 'remote.git');
    const main = box.git(['rev-parse', 'refs/heads/main'], remote);
    assert.equal(box.git(['rev-parse', 'refs/heads/develop'], remote), main);
    assert.equal(box.git(['log', '-1', '--format=%ae'], dir), '42+tester@users.noreply.github.com');
    assert.equal(box.git(['rev-list', '--count', 'main'], dir), '1');
  });

  it('creates the repo public, and every label', () => {
    const calls = box.calls();
    const create = calls.find((a) => a[0] === 'repo' && a[1] === 'create');
    assert.deepEqual(create?.slice(0, 4), ['repo', 'create', 'tester/demo-app', '--public']);
    const labels = calls.filter((a) => a[0] === 'label' && a[1] === 'create').map((a) => a[2]);
    assert.deepEqual(
      labels,
      LABELS.map((/** @type {{ name: string }} */ l) => l.name),
    );
  });

  it('writes the ledger at stage define with the platforms', () => {
    const ledger = JSON.parse(readFileSync(join(dir, '.factory', 'ledger.json'), 'utf8'));
    assert.equal(ledger.stage, 'define');
    assert.deepEqual(ledger.platforms, ['web', 'api']);
    assert.equal(ledger.repo, 'tester/demo-app');
  });

  it('installs the hooks the plugin has', () => {
    assert.equal(hooksStatus(dir).state, 'current');
  });

  it('refuses when the repo already exists, without touching the folder', () => {
    const again = join(box.root, 'again');
    const r = box.newRepo(['--name', 'demo-app', '--platforms', 'web', '--dir', again]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /tester\/demo-app already exists on GitHub/);
    assert.ok(!existsSync(again));
  });
});

describe('new-repo for an app', () => {
  const box = sandbox();
  after(box.cleanup);

  it('makes a mobile product with its settings committed', () => {
    const dir = join(box.root, 'player');
    const app = ['--app-id', 'com.example.player', '--stores', 'android,ios'];
    const r = box.newRepo(['--name', 'player', '--platforms', 'mobile', ...app, '--dir', dir]);
    assert.equal(r.status, 0, r.stderr);
    const tracked = box.git(['ls-files'], dir).split('\n');
    for (const f of ['apps/mobile/app.config.ts', '.github/workflows/mobile-preview.yml'])
      assert.ok(tracked.includes(f), f);
    assert.ok(!tracked.some((f) => f.startsWith('apps/web') || f.startsWith('apps/api')));
    const settings = JSON.parse(box.git(['show', 'main:.factory/product.json'], dir));
    assert.deepEqual(settings.platforms, ['mobile']);
    assert.deepEqual(settings.mobile, {
      id: 'com.example.player',
      stores: ['ios', 'android'],
      expoProject: '',
      ascApp: '',
    });
    assert.ok(!('appId' in settings), 'said once');
    const config = readFileSync(join(dir, 'apps', 'mobile', 'app.config.ts'), 'utf8');
    assert.match(config, /com\.example\.player/);
    const ledger = JSON.parse(readFileSync(join(dir, '.factory', 'ledger.json'), 'utf8'));
    assert.deepEqual(ledger.platforms, ['mobile']);
  });
});

describe('new-repo for an extension', () => {
  // The stand-in for GitHub has one repo, so each product gets its own.
  const boxes = [sandbox(), sandbox()];
  after(() => boxes.forEach((box) => box.cleanup()));

  it('makes one with its sites, its permissions and a key of its own, and no private key', () => {
    const sites = ['https://www.example.com/*', 'https://*.example.org/shop/*'];
    const keys = boxes.map((box) => {
      const name = 'helper';
      const dir = join(box.root, name);
      const access = ['--sites', sites.join(','), '--permissions', 'alarms'];
      const args = ['--name', name, '--platforms', 'extension', ...access, '--dir', dir];
      const r = box.newRepo(args);
      assert.equal(r.status, 0, r.stderr);
      const tracked = box.git(['ls-files'], dir).split('\n');
      assert.ok(tracked.includes('apps/extension/manifest.base.json'));
      assert.ok(!tracked.some((f) => /^(apps\/(web|api|mobile)|e2e)\//.test(f)));
      const settings = JSON.parse(box.git(['show', 'main:.factory/product.json'], dir));
      assert.deepEqual(settings.platforms, ['extension']);
      const { key, ...rest } = settings.extension;
      assert.deepEqual(rest, { sites, permissions: ['storage', 'alarms'] });
      const ledger = JSON.parse(readFileSync(join(dir, '.factory', 'ledger.json'), 'utf8'));
      assert.deepEqual(ledger.platforms, ['extension']);
      // Every file, also those that git ignores. PKCS#8 and PKCS#1 in base64 start like this, as text or not.
      const secret = /PRIVATE KEY|MII[EJ][\w+/]{2}[IQ]BA/;
      assert.doesNotMatch(r.stdout + r.stderr, secret);
      for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true }))
        if (entry.isFile())
          assert.doesNotMatch(
            readFileSync(join(entry.parentPath, entry.name), 'latin1'),
            secret,
            entry.name,
          );
      return key;
    });
    assert.notEqual(keys[0], keys[1]);
  });
});

describe('new-repo refuses', () => {
  const box = sandbox();
  after(box.cleanup);

  it('bad arguments', () => {
    for (const args of [
      ['--platforms', 'web'],
      ['--name', 'x'],
      ['--name', 'x', '--platforms', 'web,tv'],
      ['--name', 'Bad Name', '--platforms', 'web'],
      ['--name', 'x', '--platforms', 'web', '--visibility', 'internal'],
    ]) {
      const r = box.newRepo(args);
      assert.equal(r.status, 2, args.join(' '));
      assert.equal(box.calls().length, 0, 'nothing called before arguments are valid');
    }
  });

  it('platforms it has no template for, and an app without its settings, by name', () => {
    const id = ['--app-id', 'com.example.player'];
    const stores = ['--stores', 'ios'];
    const sites = ['--sites', 'https://www.example.com/*'];
    for (const [platforms, rest, why] of /** @type {[string, string[], RegExp][]} */ ([
      ['desktop', [], /^desktop: .*no template/],
      ['web,desktop', [], /^desktop: /],
      ['api', [], /^api without web/],
      ['mobile,web', [...id, ...stores], /^mobile with web: /],
      ['mobile,api', [...id, ...stores], /^mobile with api: /],
      ['web,api,mobile', [...id, ...stores], /^mobile with web and api: /],
      ['web,web', [], /once/],
      ['mobile', stores, /^the app's identifier is missing/],
      ['mobile', ['--app-id', 'com.Example.x', ...stores], /identifier "com\.Example\.x" must be/],
      ['mobile', id, /^the stores must be ios, android or both/],
      ['mobile', [...id, '--stores', 'ios,amazon'], /^the stores must be/],
      ['web', id, /only for mobile/],
      ['web', stores, /only for mobile/],
      ['extension', [], /^an extension needs at least one site/],
      ['extension', ['--sites', 'https://*.co.uk/*'], /an ending that many share/],
      ['extension', [...sites, '--permissions', 'tabs'], /permission "tabs"/],
      ['extension', [...sites, ...stores], /only for mobile/],
      ['extension,web', sites, /^extension with web: an extension is a product of its own/],
      ['mobile,extension', sites, /^extension with mobile: /],
      ['web', sites, /only for an extension/],
      ['mobile', [...id, ...stores, '--permissions', 'alarms'], /only for an extension/],
    ])) {
      const dir = join(box.root, 'refused');
      const args = ['--name', 'refused', '--platforms', platforms, ...rest, '--dir', dir];
      const r = box.newRepo(args);
      assert.equal(r.status, 2, args.join(' '));
      assert.match(r.stderr, why, args.join(' '));
      assert.ok(!existsSync(dir), 'nothing on disk');
      assert.equal(box.calls().length, 0, 'nothing on GitHub');
    }
  });

  it('a folder that is not empty, or one inside another git repo', () => {
    const full = join(box.root, 'full');
    mkdirSync(full);
    writeFileSync(join(full, 'x.txt'), 'x');
    let r = box.newRepo(['--name', 'one', '--platforms', 'web', '--dir', full]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /isn't empty/);

    const outer = join(box.root, 'outer');
    mkdirSync(outer);
    box.git(['init', '-q'], outer);
    r = box.newRepo(['--name', 'two', '--platforms', 'web', '--dir', join(outer, 'two')]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /inside another git repo/);
    assert.ok(!box.calls().some((a) => a[1] === 'create'), 'nothing created on GitHub');
  });
});

describe('hooks', () => {
  const root = mkdtempSync(join(tmpdir(), 'factory-hooks-'));
  after(() => rmSync(root, { recursive: true, force: true }));

  it('compares versions numerically', () => {
    assert.ok(compareVersions('1.10.0', '1.9.0') > 0);
    assert.ok(compareVersions('1.0', '1.0.1') < 0);
    assert.equal(compareVersions('2.0.0', '2.0'), 0);
  });

  it('reports none, current, changed, behind and ahead', () => {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    assert.equal(hooksStatus(repo).state, 'none');
    assert.equal(installHooks(repo), readVersion(GUARD_DIR));
    assert.equal(hooksStatus(repo).state, 'current');

    const guard = join(repo, '.factory', 'hooks', 'guard.mjs');
    writeFileSync(guard, readFileSync(guard, 'utf8').replace(/\n/g, '\r\n'));
    assert.equal(hooksStatus(repo).state, 'current', 'line endings alone are not a change');
    writeFileSync(guard, `${readFileSync(guard, 'utf8')}\n// edited\n`);
    assert.equal(hooksStatus(repo).state, 'changed');

    const version = join(repo, '.factory', 'hooks', 'VERSION');
    writeFileSync(version, '0.9.0\n');
    assert.equal(hooksStatus(repo).state, 'behind');
    writeFileSync(version, '99.0.0\n');
    assert.equal(hooksStatus(repo).state, 'ahead');
  });

  /** A product repo with a bare remote whose develop has hooks at `version`. */
  const productWithRemote = (/** @type {string} */ name, /** @type {string} */ version) => {
    const remote = join(root, `${name}.git`);
    const repo = join(root, name);
    mkdirSync(repo);
    const git = (/** @type {string[]} */ args, cwd = repo) =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    git(['init', '-q', '--bare', remote], root);
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 'test@example.invalid']);
    git(['config', 'user.name', 'test']);
    installHooks(repo);
    writeFileSync(join(repo, '.factory', 'hooks', 'VERSION'), `${version}\n`);
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'start']);
    git(['branch', 'develop']);
    git(['remote', 'add', 'origin', remote]);
    git(['push', '-q', 'origin', 'main', 'develop']);
    return { repo, remote, git };
  };
  const updateHooks = (/** @type {string[]} */ args, /** @type {string} */ cwd) =>
    spawnSync(process.execPath, [join(BIN, 'update-hooks.mjs'), ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, FACTORY_GH_BIN: stub('gh-stub.mjs'), GH_STUB_DIR: root },
    });

  it('update-hooks opens a PR into develop, and leaves you on your branch', () => {
    const { repo, remote, git } = productWithRemote('behind', '0.1.0');
    const want = readVersion(GUARD_DIR);
    const r = updateHooks([], repo);
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      new RegExp(`0\\.1\\.0 → ${want?.replace(/\./g, '\\.')}: https://github\\.com/`),
    );
    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
    const branch = `chore/factory-hooks-v${want}`;
    assert.equal(git(['show', `${branch}:.factory/hooks/VERSION`], remote), want);
    assert.equal(
      git(['log', '-1', '--format=%s', branch], remote),
      `chore: factory guard hooks v${want}`,
    );
    const pr = readFileSync(join(root, 'calls.log'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .find((a) => a[0] === 'pr');
    assert.deepEqual(pr?.slice(0, 6), ['pr', 'create', '--base', 'develop', '--head', branch]);
  });

  it('update-hooks refuses a dirty tree, does nothing when develop is current, and copies with --no-pr', () => {
    const { repo, git } = productWithRemote('current', String(readVersion(GUARD_DIR)));
    writeFileSync(join(repo, 'notes.txt'), 'x');
    let r = updateHooks([], repo);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /working tree has changes/);
    rmSync(join(repo, 'notes.txt'));
    r = updateHooks([], repo);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /develop already has guard hooks/);
    assert.equal(git(['branch', '--list', 'chore/*']), '', 'no branch left behind');

    writeFileSync(join(repo, '.factory', 'hooks', 'VERSION'), '0.2.0\n');
    r = updateHooks(['--no-pr'], repo);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /0\.2\.0 → .*Commit \.factory\/hooks yourself/);
    assert.equal(hooksStatus(repo).state, 'current');
    assert.equal(updateHooks(['--force'], repo).status, 2);
  });

  it('propose-hooks opens the same PR for the owner, without touching the checkout', () => {
    const { repo, remote, git } = productWithRemote('proposed', '0.1.0');
    const want = String(readVersion(GUARD_DIR));
    // Work in progress, and a file that only the old hooks had.
    writeFileSync(join(repo, 'notes.txt'), 'x');
    git(['add', 'notes.txt']);
    const before = git(['status', '--porcelain']);
    const propose = () =>
      spawnSync(process.execPath, [join(BIN, 'propose-hooks.mjs')], {
        cwd: repo,
        encoding: 'utf8',
        env: { ...process.env, FACTORY_GH_BIN: stub('gh-stub.mjs'), GH_STUB_DIR: root },
      });
    const r = propose();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /0\.1\.0 → .*https:\/\/github\.com\/.*\nThe owner merges it/);
    assert.equal(git(['status', '--porcelain']), before);
    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
    assert.equal(
      readVersion(join(repo, '.factory', 'hooks')),
      '0.1.0',
      'this checkout keeps its guard',
    );

    const branch = `chore/factory-hooks-v${want}`;
    assert.equal(git(['diff', '--name-only', 'develop', branch], remote), '.factory/hooks/VERSION');
    git(['fetch', '-q', 'origin', branch]);
    git(['stash', '-q']);
    git(['switch', '-q', '--detach', 'FETCH_HEAD']);
    assert.equal(hooksStatus(repo).state, 'current');

    git(['push', '-q', 'origin', 'HEAD:develop']);
    assert.match(propose().stdout, /develop already has guard hooks/);
  });

  it('doctor warns when a repo is behind', () => {
    const repo = join(root, 'old');
    mkdirSync(repo);
    installHooks(repo);
    writeFileSync(join(repo, '.factory', 'hooks', 'VERSION'), '0.1.0\n');
    const r = spawnSync(process.execPath, [join(BIN, 'doctor.mjs'), '--json'], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: repo,
        FACTORY_GH_BIN: stub('gh-stub.mjs'),
        GH_STUB_DIR: root,
      },
    });
    const out = JSON.parse(r.stdout);
    assert.ok(out.warnings.some((/** @type {string} */ w) => /guard hooks are 0\.1\.0/.test(w)));
    assert.ok(out.fixes.some((/** @type {string} */ f) => /update-hooks\.mjs/.test(f)));
  });
});

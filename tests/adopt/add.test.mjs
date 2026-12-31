// @ts-check
// adopt-repo.mjs adds the factory beside existing code (R5.2, R5.4, R5.9). The last test installs and
// checks a real one, with FACTORY_TEST_TOOLCHAIN=1, as in plugin-ci's `templates` job.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergePackage } from '../../plugins/factory/scripts/lib/adopt.mjs';
import { readProduct } from '../../plugins/factory/scripts/lib/product.mjs';
import { plan } from '../../plugins/factory/templates/common/scripts/release-plan.mjs';
import {
  TEMPLATES_DIR,
  operateSources,
  planRender,
  templateValues,
} from '../../plugins/factory/scripts/lib/templates.mjs';
import { EXTENSION, PLAYER, adopt, git, removeAll, repoWith, snapshot, write } from './harness.mjs';

after(removeAll);

const TOOLCHAIN = process.env.FACTORY_TEST_TOOLCHAIN === '1';
const BRANCH = 'factory/adopt';
const MERGED = ['package.json', '.gitignore', '.gitattributes', '.prettierignore'];

/** A repo with the odd cases that a real one may have. */
const ODD = {
  ...PLAYER,
  'src/deep/old.js': 'export default 1\n',
  'src/deep/old.test.js': "import test from 'node:test'\ntest('deep', () => {})\n",
  'test/helper.js': "import test from 'node:test'\ntest('in test/', () => {})\n",
  'windows.txt': 'one\r\ntwo\r\n',
  'photo [1] (copy).js': 'var a = 1\n',
  "it's.js": 'var b = 1\n',
  'dist/site.js': 'var c = 1\n',
  'scripts/mine.js': 'var d = 1\n',
  '.editorconfig': '[*]\nindent_style = tab\nindent_size = 8\n',
  '.gitignore': '*.tmp\n',
  '.gitattributes': '*.svg binary\n',
  '.prettierignore': 'sounds\n',
};

/** Adopts a repo, which must work, and checks the commit out beside it. @param {ReturnType<typeof repoWith>} repo @param {Parameters<typeof adopt>[2]} [options] */
function added(repo, options) {
  const out = adopt(repo, [], options);
  assert.equal(out.status, 0, out.stdout + out.stderr);
  const clone = `${repo.dir}-adopted`;
  git(repo.dir, 'clone', '-q', '-b', BRANCH, repo.dir, clone);
  return { ...out, clone };
}

/** @param {string} dir @param {string} at */
const blobs = (dir, at) =>
  new Map(
    git(dir, '-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', at)
      .split('\0')
      .filter(Boolean)
      .map((line) => /** @type {[string, string]} */ ([line.split('\t')[1], line.split('\t')[0]])),
  );

describe('adopt-repo', () => {
  const repo = repoWith(ODD);
  const before = snapshot(repo.dir);
  const { json, clone } = added(repo);
  const settings = readProduct(clone);

  it('commits the factory on main, and changes only the four merged files', () => {
    const [was, is] = [blobs(clone, 'origin/main'), blobs(clone, 'HEAD')];
    for (const [file, blob] of was)
      if (!MERGED.includes(file)) assert.equal(is.get(file), blob, file);
    const fresh = [...is.keys()].filter((file) => !was.has(file)).sort();
    assert.deepEqual(fresh, json.added);
    assert.equal(json.branch, BRANCH);
    assert.equal(git(clone, 'rev-parse', 'HEAD^'), git(clone, 'rev-parse', 'origin/main'));
    assert.match(git(clone, 'log', '-1', '--format=%B'), /^Factory-Adopt: v1$/m);
    assert.equal(
      readFileSync(join(clone, 'spec/INTENT.md'), 'utf8'),
      readFileSync(repo.intent, 'utf8'),
    );
    for (const file of ['.factory/hooks/guard.mjs', 'pnpm-lock.yaml', 'labels.json'])
      assert.ok(is.has(file), file);
  });

  it('leaves the checkout as it was, but for its branch and one ignored file', () => {
    const now = snapshot(repo.dir);
    const changed = now.filter((line) => !before.includes(line)).map((line) => line.split(' ')[0]);
    assert.equal(before.filter((line) => !now.includes(line)).length, 1, 'only info/exclude');
    assert.ok(
      changed.every((file) => /[\\/](?:exclude|adopt)$/.test(file)),
      String(changed),
    );
    assert.equal(git(repo.dir, 'status', '--porcelain'), '', 'the intent file is ignored');
    assert.equal(git(repo.dir, 'worktree', 'list').split('\n').length, 1);
  });

  it('merges the four: its own lines after theirs, but before them in .gitattributes', () => {
    const text = (/** @type {string} */ file) => readFileSync(join(clone, file), 'utf8');
    assert.match(text('.gitignore'), /^\*\.tmp\n[\s\S]*node_modules/);
    assert.match(text('.gitattributes'), /\n\*\.svg binary\n$/);
    assert.match(
      text('.prettierignore'),
      /^sounds\n[\s\S]*\n\/\*\n!\/apps\/\n[\s\S]*pnpm-lock\.yaml[\s\S]*\/ipod\.js\n/,
    );
    const pkg = JSON.parse(text('package.json'));
    assert.equal(pkg.scripts.start, 'python3 serve.py');
    assert.match(pkg.scripts.test, /^vitest run/);
    assert.equal(pkg.name, 'todo-app');
    assert.equal(git(clone, 'check-ignore', '--no-index', 'x/dist/a').length > 0, true);
    assert.equal(git(clone, 'ls-files', '-ci', '--exclude-standard'), '', 'nothing kept is hidden');
  });

  it('original:test runs the tests that ran before, and none of the factory', () => {
    const names = (/** @type {string} */ dir, /** @type {string} */ command) => {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const options = { cwd: dir, env, shell: true, encoding: /** @type {const} */ ('utf8') };
      const r = spawnSync(`${command} --test-reporter=tap`, options);
      return [...r.stdout.matchAll(/^# Subtest: (.*)$/gm)].map((m) => m[1]).sort();
    };
    const scripts = JSON.parse(readFileSync(join(clone, 'package.json'), 'utf8')).scripts;
    const ran = names(repo.dir, 'node --test');
    assert.deepEqual(ran, ['deep', 'in test/', 'volume']);
    // The reporter must come before the files.
    const own = scripts['original:test'].replace('node --test', 'node --test-reporter=tap --test');
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(own, { cwd: clone, env, shell: true, encoding: 'utf8' });
    assert.deepEqual(
      [...r.stdout.matchAll(/^# Subtest: (.*)$/gm)].map((m) => m[1]).sort(),
      ran,
      r.stdout + r.stderr,
    );
  });

  it('limits a bare node --test whatever its options are, or refuses when it cannot', () => {
    const own = (/** @type {string} */ test, /** @type {string[]} */ paths = ['a/b.test.js']) => {
      const pkg = JSON.stringify({ scripts: { test, pretest: 'echo' } });
      const { text, problems } = mergePackage(pkg, '{"scripts":{"test":"x"}}', paths);
      const { scripts } = JSON.parse(text);
      assert.equal(scripts['preoriginal:test'], 'echo');
      return problems.length ? null : scripts['original:test'];
    };
    const files = '"a/*.test.js"';
    for (const [before, now] of [
      ['node --test', `node --test ${files}`],
      ['node --test --test-reporter spec', `node --test --test-reporter spec ${files}`],
      ['node --import tsx --test 2>&1 | tee x', `node --import tsx --test ${files} 2>&1 | tee x`],
      ['tsx --test && node --test', `tsx --test ${files} && node --test ${files}`],
      ['node --test --some-new spec', `node --test --some-new spec ${files}`],
      ['node --test a', 'node --test a'],
      ['node --test --watch a/b.test.js', 'node --test --watch a/b.test.js'],
      ['node run.js --test', 'node run.js --test'],
    ])
      assert.equal(own(before), now);
    assert.equal(own('node --test', ['i.js']), 'node --test "*.test.js"');
    for (const path of ['app/[id]/page.test.js', 'app/$id/a.test.js'])
      assert.equal(own('node --test', [path]), null, path);
  });

  it("tells later sessions which code is the owner's, and which command runs its tests", () => {
    const text = readFileSync(join(clone, 'CLAUDE.md'), 'utf8');
    assert.match(text, /## The code from before the factory/);
    assert.match(text, /outside the factory's folders \(`apps\/`, `packages\/`,/);
    assert.match(text, /`npm run original:test` runs the owner's/);
  });

  it('lists a whole folder only where it adds nothing', () => {
    assert.deepEqual(settings?.existing, json.existing);
    for (const path of ['src/', 'sounds/', 'dist/', 'test/', 'docs/img/', 'docs/notes.md'])
      assert.ok(json.existing.includes(path), path);
    for (const path of ['scripts/mine.js', "it's.js", 'photo [1] (copy).js'])
      assert.ok(json.existing.includes(path), path);
    for (const path of ['docs/', 'scripts/', ...MERGED])
      assert.ok(!json.existing.includes(path), path);
  });

  // plugin-ci's `templates` job doesn't install this repo's packages.
  it(
    'has ESLint, Prettier and release.yml skip those, and what the owner adds beside them',
    { skip: TOOLCHAIN },
    async () => {
      const { ESLint } = await import('eslint');
      const { getFileInfo } = await import('prettier');
      // The parts of its settings that say what to skip. typescript-eslint isn't installed here.
      for (const name of ['@eslint/js', 'globals']) {
        mkdirSync(join(clone, 'node_modules', name, '..'), { recursive: true });
        const real = fileURLToPath(new URL(`../../node_modules/${name}`, import.meta.url));
        symlinkSync(real, join(clone, 'node_modules', name), 'junction');
      }
      write(clone, {
        'node_modules/typescript-eslint/package.json': '{"type":"module","exports":"./index.js"}',
        'node_modules/typescript-eslint/index.js':
          'export default { config: (...all) => all.map(({ rules, ...c }) => c), configs: { recommended: [] } };\n',
      });
      const eslint = new ESLint({ cwd: clone });
      const ignorePath = join(clone, '.prettierignore');
      const release = readFileSync(join(clone, '.github/workflows/release.yml'), 'utf8');
      const block = /paths:\n((?: +- .*\n)+)/.exec(release)?.[1] ?? '';
      const patterns = [...block.matchAll(/- (['"])(.*)\1$/gm)].map(([, quote, text]) =>
        quote === "'" ? text.replace(/''/g, "'") : JSON.parse(`"${text}"`),
      );
      // GitHub's filter patterns, but for the signs that adopting always escapes. The last match wins.
      const matchers = patterns.map((pattern) => {
        const p = pattern.replace(/^!/, '');
        assert.doesNotMatch(p.replace(/\\./g, ''), /[?+[\]!]/, p);
        const parts = p.replace(
          /\\(.)|(\*\*)|(\*)|([.()|^${}])/g,
          (/** @type {string[]} */ ...m) => (m[2] ? '.*' : m[3] ? '[^/]*' : `\\${m[1] ?? m[0]}`),
        );
        return { starts: p === pattern, test: new RegExp(`^${parts}$`) };
      });
      const skipped = (/** @type {string} */ file) =>
        !matchers.findLast((m) => m.test.test(file))?.starts;

      const theirs = Object.keys(ODD).filter((file) => !MERGED.includes(file));
      for (const file of theirs) {
        assert.ok(skipped(file), `release.yml: ${file}`);
        const { ignored } = await getFileInfo(join(clone, file), { ignorePath });
        assert.ok(ignored, `Prettier: ${file}`);
        if (/\.m?js$/.test(file))
          assert.ok(await eslint.isPathIgnored(join(clone, file)), `ESLint: ${file}`);
      }
      for (const file of ['pnpm-lock.yaml', '.factory/product.json', '.factory/operate/TRIAGE.md'])
        assert.ok((await getFileInfo(join(clone, file), { ignorePath })).ignored, file);
      for (const file of [
        ...[
          '.github/dependabot.yml',
          '.github/late.js',
          '.github/workflows/mine2.yml',
          '.claude/commands/x.md',
        ],
        ...['e2e/site.js', 'playwright.config.ts', 'tailwind.config.ts'],
        'src/deep/new.js',
        'new.mjs',
        'photo 1 copy.js',
        'lib/a.js',
        'new.json',
      ]) {
        assert.ok(skipped(file), `release.yml: ${file}`);
        const { ignored } = await getFileInfo(join(clone, file), { ignorePath });
        assert.ok(ignored, `Prettier: ${file}`);
        if (/\.m?js$/.test(file))
          assert.ok(await eslint.isPathIgnored(join(clone, file)), `ESLint: ${file}`);
      }
      for (const file of [
        ...['scripts/new.mjs', 'apps/mobile/src/new.ts', 'apps/mobile/new.js'],
        ...['packages/shared/src/new.js', 'eslint.config.mjs', '.github/workflows/ci.yml'],
      ]) {
        assert.ok(!skipped(file), `release.yml: ${file}`);
        const { ignored } = await getFileInfo(join(clone, file), { ignorePath });
        assert.ok(!ignored, `Prettier: ${file}`);
        if (/\.m?js$/.test(file))
          assert.ok(!(await eslint.isPathIgnored(join(clone, file))), `ESLint: ${file}`);
      }
      for (const file of json.added.filter((/** @type {string} */ f) =>
        /^(?:apps|packages)\//.test(f),
      ))
        assert.ok(!skipped(file), file);
    },
  );

  it('the merge of the adoption releases nothing', () => {
    git(clone, 'fetch', '-q', '--tags');
    const result = plan({ event: 'push', sha: git(clone, 'rev-parse', 'HEAD'), cwd: clone });
    assert.equal(result.deploy, 'false');
  });

  it('makes the commit again from a new main while GitHub has none, and not after', () => {
    const late = repoWith();
    const hook = join(late.origin, 'hooks', 'update');
    writeFileSync(hook, '#!/bin/sh\ntest "$1" != refs/heads/factory/adopt\n', { mode: 0o755 });
    const push = (/** @type {string} */ file) => {
      write(late.dir, { [file]: 'export {}\n' });
      git(late.dir, 'add', file);
      git(late.dir, 'commit', '-q', '-m', file);
      git(late.dir, 'push', '-q', 'origin', 'main');
    };
    assert.equal(adopt(late).status, 4);
    const tree = git(late.dir, 'rev-parse', `${BRANCH}^{tree}`);
    assert.equal(adopt(late).status, 4);
    assert.equal(git(late.dir, 'rev-parse', `${BRANCH}^{tree}`), tree);
    push('late.js');
    writeFileSync(hook, '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(adopt(late).status, 0);
    assert.equal(git(late.dir, 'show', `${BRANCH}:late.js`), 'export {}');
    const sha = git(late.origin, 'rev-parse', BRANCH);
    push('later.js');
    assert.equal(adopt(late).status, 0);
    assert.equal(git(late.origin, 'rev-parse', BRANCH), sha);
  });

  it("runs none of the owner's git hooks", () => {
    const hooked = repoWith();
    for (const hook of ['pre-commit', 'post-checkout', 'commit-msg', 'post-commit'])
      writeFileSync(
        join(hooked.dir, '.git', 'hooks', hook),
        '#!/bin/sh\ntouch "$0.ran"\nexit 1\n',
        {
          mode: 0o755,
        },
      );
    assert.equal(adopt(hooked).status, 0);
    for (const hook of ['pre-commit', 'post-checkout', 'commit-msg', 'post-commit'])
      assert.ok(!existsSync(join(hooked.dir, '.git', 'hooks', `${hook}.ran`)), hook);
  });

  it('keeps commits that the owner put on the branch before it reached GitHub', () => {
    const own = repoWith();
    const hook = join(own.origin, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    assert.equal(adopt(own).status, 4);
    git(own.dir, 'switch', '-q', BRANCH);
    git(own.dir, 'commit', '-q', '--allow-empty', '-m', 'Mine');
    const sha = git(own.dir, 'rev-parse', 'HEAD');
    const here = adopt(own);
    assert.match(here.json.problems[0].problem, /commits of its own|is checked out/);
    git(own.dir, 'switch', '-q', 'main');
    writeFileSync(hook, '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(adopt(own).status, 0);
    assert.equal(git(own.origin, 'rev-parse', BRANCH), sha);
  });

  it('clears what a stopped run left, and works in a sparse checkout', () => {
    const stopped = repoWith(ODD);
    const temp = mkdtempSync(join(tmpdir(), 'factory-adopt-'));
    git(stopped.dir, 'worktree', 'add', '-q', '--detach', join(temp, 'repo'), 'main');
    // No process has this number.
    writeFileSync(join(temp, 'pid'), '99999999');
    git(stopped.dir, 'sparse-checkout', 'set', 'src');
    const out = adopt(stopped);
    assert.equal(out.status, 0, out.stdout);
    assert.ok(!existsSync(temp));
    assert.equal(git(stopped.dir, 'worktree', 'list').split('\n').length, 1);
  });

  it('keeps a batch file as Windows needs it', () => {
    const { clone: dir } = added(repoWith({ ...PLAYER, 'run.bat': 'a\nb\n', 'crlf.cmd': 'a\r\n' }));
    assert.match(git(dir, 'check-attr', 'eol', 'run.bat'), /: crlf$/);
    assert.match(readFileSync(join(dir, 'run.bat'), 'utf8'), /^a\r\nb\r\n$/);
    assert.match(readFileSync(join(dir, 'crlf.cmd'), 'utf8'), /^a\r\n$/);
    assert.equal(git(dir, 'status', '--porcelain'), '');
  });

  it('leaves nothing behind when the packages cannot be installed', () => {
    const failing = repoWith();
    const bin = join(failing.dir, '..', 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'pnpm.mjs'), "console.error('no network'); process.exit(1);\n");
    const was = snapshot(failing.dir);
    const { status, json: out } = adopt(failing, [], {
      env: { FACTORY_PNPM_BIN: join(bin, 'pnpm.mjs') },
    });
    assert.equal(status, 1);
    assert.match(out.problems[0].problem, /pnpm install failed:\nno network/);
    assert.deepEqual(snapshot(failing.dir), was);
  });

  it('adopts a repo with only a README, whose settings list no existing code', () => {
    const { json: out, clone: dir } = added(repoWith({ 'README.md': '# Mine\n' }), {
      platform: ['--platforms', 'web,api'],
    });
    assert.deepEqual(out.existing, []);
    assert.deepEqual(readProduct(dir)?.existing, []);
    assert.equal(readFileSync(join(dir, 'README.md'), 'utf8'), '# Mine\n');
    assert.deepEqual(out.merged, {});
  });

  it('makes a repo with only a README the extension that new-repo makes', () => {
    const { clone: dir } = added(repoWith({ 'README.md': '# Mine\n' }), { platform: EXTENSION });
    const product = readProduct(dir);
    assert.deepEqual([product?.platforms, product?.existing], [['extension'], []]);
    assert.deepEqual(product?.extension, {
      key: product?.extension?.key,
      sites: ['https://www.example.com/*', 'https://*.example.org/*'],
      permissions: ['storage', 'alarms'],
    });
    const values = templateValues({
      ...{ name: 'todo-app', title: 'Player', description: 'A music player.' },
      ...{ owner: 'octo', factoryRepo: product?.factoryRepo ?? '' },
    });
    const sources = [
      ...['common', 'extension'].map((name) => join(TEMPLATES_DIR, name)),
      ...operateSources(['extension']),
    ];
    // What adopting changes: the README it leaves out of the checks, and how the lines end.
    const adapted = [
      'README.md',
      '.prettierignore',
      '.prettierrc.json',
      '.github/workflows/release.yml',
    ];
    for (const [file, contents] of planRender(sources, '/nowhere', values))
      if (!adapted.includes(file))
        assert.equal(readFileSync(join(dir, file), 'utf8').trim(), String(contents).trim(), file);
    assert.match(
      readFileSync(join(dir, '.github/workflows/release.yml'), 'utf8'),
      /paths-ignore:[^]*README\.md[^]*release-extension/,
    );
  });

  it("keeps an extension's key when it runs again, also when it makes the commit again", () => {
    const repo = repoWith({ 'README.md': '# Mine\n' });
    const key = (/** @type {string} */ dir) =>
      JSON.parse(git(dir, 'show', `${BRANCH}:.factory/product.json`)).extension.key;
    const hook = join(repo.origin, 'hooks', 'update');
    writeFileSync(hook, '#!/bin/sh\ntest "$1" != refs/heads/factory/adopt\n', { mode: 0o755 });
    assert.equal(adopt(repo, [], { platform: EXTENSION }).status, 4);
    const first = key(repo.dir);
    const commit = git(repo.dir, 'rev-parse', BRANCH);
    write(repo.dir, { LICENSE: 'MIT\n' });
    git(repo.dir, 'add', 'LICENSE');
    git(repo.dir, 'commit', '-q', '-m', 'A licence');
    git(repo.dir, 'push', '-q', 'origin', 'main');
    writeFileSync(hook, '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(adopt(repo, [], { platform: EXTENSION }).status, 0);
    assert.notEqual(git(repo.dir, 'rev-parse', BRANCH), commit);
    assert.deepEqual([key(repo.dir), key(repo.origin)], [first, first]);
    assert.equal(adopt(repo, [], { platform: EXTENSION }).status, 0);
    assert.equal(key(repo.origin), first);
    // That branch stays as it is, so it can't take other access without a word.
    const other = ['--platforms', 'extension', '--sites', 'https://other.example.net/*'];
    const refused = adopt(repo, [], { platform: other });
    assert.equal(refused.status, 1);
    assert.match(
      refused.json.problems[0].problem,
      /has other sites or permissions than these: .*www\.example\.com/,
    );
    assert.equal(key(repo.origin), first);
  });
});

describe('an adopted repo', { skip: !TOOLCHAIN }, () => {
  it('passes factory:check and builds as an extension, with the settings of the PR', () => {
    const repo = repoWith({ 'README.md': '# Mine\n\n*  a list\n', '.gitignore': '*.tmp\n' });
    const { clone } = added(repo, { platform: EXTENSION, env: { FACTORY_PNPM_BIN: '' } });
    const env = { ...process.env, FACTORY_BASE: '' };
    delete (/** @type {NodeJS.ProcessEnv} */ (env).NODE_TEST_CONTEXT);
    for (const command of [
      ...['pnpm install --frozen-lockfile', 'pnpm factory:check', 'pnpm build'],
      'node apps/extension/scripts/check-package.mjs apps/extension/dist',
    ]) {
      const r = spawnSync(command, { cwd: clone, env, shell: true, encoding: 'utf8' });
      assert.equal(r.status, 0, `${command}\n${r.stdout}${r.stderr}`);
    }
    const built = JSON.parse(
      readFileSync(join(clone, 'apps/extension/dist/manifest.json'), 'utf8'),
    );
    assert.deepEqual(built.host_permissions, readProduct(clone)?.extension?.sites);
  });

  it('passes factory:check, keeps its own tests, and has new code checked', () => {
    // One of the owner's packages runs an install script, which pnpm must be told to allow.
    const pkg = { ...JSON.parse(PLAYER['package.json']), dependencies: { esbuild: '0.28.2' } };
    const repo = repoWith({ ...ODD, 'package.json': JSON.stringify(pkg) });
    const { clone, github } = added(repo, { env: { FACTORY_PNPM_BIN: '' } });
    assert.match(github.writes()[0][1].body, /\*\*Install scripts:\*\* `esbuild` runs one/);
    const run = (/** @type {string} */ command) => {
      const env = { ...process.env, FACTORY_BASE: '', EXPO_OFFLINE: '1' };
      delete (/** @type {NodeJS.ProcessEnv} */ (env).NODE_TEST_CONTEXT);
      const r = spawnSync(command, { cwd: clone, env, shell: true, encoding: 'utf8' });
      return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
    };
    const installed = run('pnpm install --frozen-lockfile');
    assert.ok(installed.ok, installed.out);
    const checked = run('pnpm factory:check');
    assert.ok(checked.ok, checked.out);
    const own = run('pnpm run original:test');
    assert.ok(own.ok, own.out);
    write(clone, { 'scripts/new.mjs': 'const unused = 1;\n' });
    assert.match(run('pnpm factory:check').out, /unused/);
  });
});

// @ts-check
// adopt-repo.mjs --check (R5.3): every problem at once, each with its fix, and nothing changed.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { recorded } from '../fixtures/gh-rest/cloud.mjs';
import { EXTENSION, PLAYER, adopt, git, removeAll, repoWith, snapshot, write } from './harness.mjs';

after(removeAll);

/** @typedef {ReturnType<typeof repoWith>} Repo */

/**
 * Runs the check, and proves that it changed nothing here or on GitHub.
 * @param {Repo} repo
 * @param {Parameters<typeof adopt>[2]} [options]
 */
function check(repo, options) {
  const before = [snapshot(repo.dir), snapshot(repo.origin)];
  const result = adopt(repo, ['--check'], options);
  assert.deepEqual([snapshot(repo.dir), snapshot(repo.origin)], before, 'nothing changed');
  assert.deepEqual(result.github.writes(), []);
  return result;
}

/**
 * The problems of a repo, which must be refused.
 * @param {Repo} repo
 * @param {Parameters<typeof adopt>[2]} [options]
 */
function refused(repo, options) {
  const { status, json, stdout, stderr } = check(repo, options);
  assert.equal(status, 1, stdout + stderr);
  assert.equal(json.ok, false);
  for (const { problem, fix } of json.problems) assert.ok(problem && fix, problem);
  return json.problems.map((/** @type {any} */ p) => p.problem);
}

/** One problem that says this. @param {string[]} problems @param {RegExp} pattern */
const says = (problems, pattern) => {
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], pattern);
};

describe('adopt-repo --check', () => {
  it('with nothing in the way says what it would add, merge and leave alone', () => {
    const repo = repoWith({ ...PLAYER, '.gitignore': '*.tmp\n' });
    const { status, json } = check(repo, {
      answers: { '': { ...recorded[''], default_branch: 'main', has_pages: true } },
    });
    assert.equal(status, 0, JSON.stringify(json));
    assert.deepEqual(Object.keys(json), ['ok', 'added', 'merged', 'existing', 'live']);
    for (const file of [
      ...['apps/mobile/app.config.ts', 'spec/INTENT.md', '.factory/product.json'],
      ...['.factory/hooks/guard.mjs', '.factory/protection/factory-main.json', 'pnpm-lock.yaml'],
    ])
      assert.ok(json.added.includes(file), file);
    for (const file of Object.keys(PLAYER)) assert.ok(!json.added.includes(file), file);
    assert.deepEqual(Object.keys(json.merged).sort(), ['.gitignore', 'package.json']);
    assert.ok(json.merged['package.json'].includes('your script "test" is now "original:test"'));
    assert.deepEqual(json.existing, [
      ...['docs/img/', 'docs/notes.md', 'index.html', 'ipod.js', 'ipod.test.js'],
      ...['serve.py', 'sounds/'],
    ]);
    assert.deepEqual(json.live, [{ kind: 'pages', what: 'GitHub Pages' }]);
  });

  it('takes a site, a repo with only a README, and a session branch that is where main is', () => {
    assert.equal(check(repoWith(), { platform: ['--platforms', 'web,api'] }).status, 0);
    const bare = check(repoWith({ 'README.md': '# Player\n' }));
    assert.equal(bare.status, 0, bare.stdout);
    assert.deepEqual([bare.json.existing, bare.json.merged], [[], {}]);
    const session = repoWith();
    git(session.dir, 'switch', '-q', '-c', 'claude/session');
    assert.equal(check(session).status, 0);
  });

  it('names uncommitted work, but not the intent file it was given', () => {
    const repo = repoWith();
    write(repo.dir, { 'new file.js': '', 'ipod.js': 'export {}\n' });
    says(refused(repo), /uncommitted work here \(ipod\.js, new file\.js\)/);
    write(repo.dir, { 'idea.md': 'An app.\n' });
    says(refused({ ...repo, intent: `${repo.dir}/idea.md` }), /\(ipod\.js, new file\.js\)/);
  });

  it('names a repo without a commit, and code that is not on main', () => {
    const empty = refused(repoWith({}, { commit: false }));
    assert.ok(
      empty.some((/** @type {string} */ p) => /no commit yet/.test(p)),
      String(empty),
    );
    const ahead = repoWith();
    git(ahead.dir, 'commit', '-q', '--allow-empty', '-m', 'Only here');
    says(refused(ahead), /has commits of its own/);
  });

  it('guesses nothing when git cannot read the checkout or the files of main', () => {
    const unread = repoWith();
    write(unread.dir, { '.git/index': 'broken' });
    const problems = refused(unread);
    assert.match(problems.join('\n'), /git can't read this checkout/);
    const partial = repoWith();
    const blob = git(partial.dir, 'rev-parse', 'HEAD:package.json');
    rmSync(join(partial.dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    assert.equal(check(partial).status, 4);
  });

  it('asks about the repo that origin is, not another remote', () => {
    const fork = repoWith();
    git(fork.dir, 'remote', 'add', 'upstream', 'https://github.com/them/parent.git');
    const { status, github } = check(fork);
    assert.equal(status, 0);
    assert.ok(!github.calls().some((/** @type {any} */ c) => JSON.stringify(c).includes('them')));
  });

  it('takes a submodule as a folder that it reads nothing of', () => {
    /** @type {Record<string, string>[]} */
    const repos = [PLAYER, { 'README.md': '' }, { 'package.json': '{}' }];
    for (const files of repos) {
      const repo = repoWith(files);
      const sha = git(repo.dir, 'rev-parse', 'HEAD');
      const add = (/** @type {string} */ path) => {
        git(repo.dir, 'update-index', '--add', '--cacheinfo', `160000,${sha},${path}`);
        git(repo.dir, 'commit', '-q', '-m', 'A submodule');
        git(repo.dir, 'push', '-q', 'origin', 'main');
        mkdirSync(join(repo.dir, path), { recursive: true });
      };
      add('lib/theme');
      const { json } = check(repo);
      assert.ok(json.existing.includes('lib/'), JSON.stringify(json));
      if (files === PLAYER) continue;
      add('docs');
      assert.match(refused(repo).join('\n'), /has them already: docs/);
    }
  });

  it('names branches that would block its own', () => {
    const there = repoWith();
    git(there.dir, 'push', '-q', 'origin', 'main:develop/old');
    git(there.dir, 'branch', 'factory');
    says(refused(there), /beside these: develop\/old, factory$/);
  });

  it('names a default branch that is not main, and a develop here or on GitHub', () => {
    const master = repoWith(PLAYER, { branch: 'master' });
    says(
      refused(master, { answers: { '': { ...recorded[''], default_branch: 'master' } } }),
      /default branch is master/,
    );
    const there = repoWith();
    git(there.dir, 'push', '-q', 'origin', 'main:develop');
    says(refused(there), /there is a develop branch already/);
    const here = repoWith();
    git(here.dir, 'branch', 'develop');
    says(refused(here), /there is a develop branch already/);
  });

  it('knows its own branch by its commit, and refuses any other and one whose PR is closed', () => {
    const branch = (/** @type {Repo} */ { dir }, /** @type {string[]} */ ...message) => {
      git(dir, 'switch', '-q', '-c', 'factory/adopt');
      git(dir, 'commit', '-q', '--allow-empty', ...message.flatMap((m) => ['-m', m]));
      git(dir, 'push', '-q', 'origin', 'factory/adopt');
      git(dir, 'switch', '-q', 'main');
    };
    const head = { ...recorded['/pulls'][0].head, ref: 'factory/adopt' };
    const pr = (/** @type {object} */ more) => ({
      '/pulls': [{ ...recorded['/pulls'][0], number: 7, head, ...more }],
    });
    const foreign = repoWith();
    branch(foreign, 'My own');
    says(refused(foreign), /branch factory\/adopt that the factory didn't make/);

    const own = repoWith();
    branch(own, 'Add the factory', 'Factory-Adopt: v1');
    assert.equal(check(own).status, 0, 'no PR yet');
    const open = { state: 'open', merged_at: null };
    assert.equal(check(own, { answers: pr(open) }).status, 0);
    const closed = { state: 'closed', merged_at: null };
    says(refused(own, { answers: pr(closed) }), /\(#7\) was closed without merging/);
    const stranger = { ...head, repo: { full_name: 'someone/todo-app' } };
    assert.equal(check(own, { answers: pr({ ...closed, head: stranger }) }).status, 0);
    const merged = { state: 'closed', merged_at: '2026-12-30T10:00:00Z' };
    says(refused(own, { answers: pr(merged) }), /added already, in PR #7/);
  });

  it('names apps/ and packages/, and every file that would collide, whatever its case', () => {
    says(refused(repoWith({ ...PLAYER, 'apps/web/x.js': '' })), /the repo has apps\//);
    says(refused(repoWith({ ...PLAYER, Packages: '' })), /the repo has Packages\//);
    const taken = { 'claude.md': '', tasks: '', 'constraints.md/x': '', 'pnpm-lock.yaml': '' };
    const all = { ...taken, '.github/workflows/ci.yml': '' };
    const problems = refused(repoWith({ ...PLAYER, ...all }));
    says(problems, /the factory needs these names, and the repo has them already/);
    for (const file of Object.keys(all)) assert.ok(problems[0].includes(file), file);
  });

  it('leaves an existing README and licence, whatever their ending', () => {
    const { json } = check(repoWith({ ...PLAYER, 'README.md': '', 'readme.txt': '', LICENSE: '' }));
    assert.ok(json.ok);
    assert.ok(!json.added.some((/** @type {string} */ f) => /^(?:readme|license)/i.test(f)));
  });

  it('names files that do the same job as its own, or would hide them', () => {
    const cases = /** @type {[Record<string, string>, RegExp][]} */ ([
      [{ 'package-lock.json': '{}' }, /another package manager \(package-lock\.json\)/],
      [{ 'yarn.lock': '' }, /another package manager/],
      [{ 'bun.lock': '' }, /another package manager/],
      [{ 'eslint.config.js': '' }, /in place of the factory's: eslint\.config\.js/],
      [{ '.prettierrc': '' }, /in place of the factory's: \.prettierrc/],
      [{ '.github/.prettierrc': '' }, /in place of the factory's: \.github\/\.prettierrc/],
      [
        { '.gitattributes': '*.png filter=lfs diff=lfs merge=lfs -text\n' },
        /such as Git LFS: apps/,
      ],
      [{ '.gitattributes': '* text eol=crlf\n' }, /\.gitattributes would give .* line endings/],
      [{ 'node_modules/a/index.js': '' }, /node_modules\/ is in git/],
      [{ 'spec/SPEC.md': '' }, /has them already: spec\/SPEC\.md/],
      [{ 'spec/cycles/one.json': '' }, /has them already: spec\/cycles\/one\.json/],
      [{ '.gitignore': 'tmp/\n*.json\n' }, /ignore rules .* \*\.json in \.gitignore/],
      [{ '.gitignore': 'docs\n' }, /docs in \.gitignore/],
    ]);
    for (const [files, pattern] of cases) says(refused(repoWith({ ...PLAYER, ...files })), pattern);
    const fine = { 'sounds/.prettierrc': '', 'sounds/.gitattributes': '* eol=crlf\n' };
    assert.equal(check(repoWith({ ...PLAYER, ...fine })).status, 0);
    const e2e = repoWith({ ...PLAYER, 'e2e/login.spec.ts': '' });
    says(refused(e2e, { platform: ['--platforms', 'web'] }), /the repo has e2e\//);
    assert.equal(check(e2e).status, 0, 'an app has none');
  });

  it('names .js files that Node would load in another way', () => {
    const old = { ...PLAYER, 'package.json': '{ "scripts": { "start": "node ipod.js" } }' };
    says(refused(repoWith(old)), /load these files in another way.*ipod\.js/);
    // With no package.json they're a page's scripts, unless they say otherwise.
    const page = Object.fromEntries(Object.entries(PLAYER).filter(([f]) => f !== 'package.json'));
    assert.equal(check(repoWith(page)).status, 0);
    says(refused(repoWith({ ...page, 'tool.js': 'module.exports = 1' })), /: tool\.js$/);
    const both = 'typeof module == "object" ? (module.exports = f()) : (window.f = f());';
    const site = {
      'vendor/f.min.js': both,
      'old.js': 'require("x")',
      'index.html': '<script src="old.js">',
    };
    assert.equal(check(repoWith({ ...page, ...site })).status, 0);
    const more = {
      'package.json': '{ "bin": "bin/cli" }',
      'bin/cli': '#!/usr/bin/env node\nrequire("fs")\n',
      'tool.ts': 'require("fs")\n',
      'types.ts': 'export type A = 1\n',
      Makefile: 'all:\n',
    };
    says(refused(repoWith(more)), /: bin\/cli, tool\.ts$/);
    const nested = { 'old/package.json': '{}', 'old/tool.js': 'module.exports = 1' };
    assert.equal(check(repoWith({ ...page, ...nested })).status, 0);
  });

  it('names a workflow or a script that runs a script which would be renamed', () => {
    const flow = (/** @type {string} */ run) => ({
      ...PLAYER,
      '.github/workflows/mine.yml': `on: push\njobs:\n  a:\n    steps:\n      - run: ${run}\n`,
    });
    for (const run of ['npm test', 'npm t', 'npm run test', 'node --run test', 'pnpm -s test'])
      says(refused(repoWith(flow(run))), /mine\.yml runs the script "test"/);
    for (const run of [
      'node --test',
      'node --test --test-reporter spec',
      'node --import tsx --test 2>&1 | tee x',
      'npx tsx --test',
    ])
      says(refused(repoWith(flow(run))), /mine\.yml runs "node --test"/);
    for (const run of ['npx jest', 'npx vitest run --coverage', 'bun test'])
      says(refused(repoWith(flow(run))), /mine\.yml runs (?:jest|vitest|bun test), which/);
    for (const run of ['npx jest src/', 'npx vitest run --config my.ts', 'npm run jest:ci'])
      assert.equal(check(repoWith(flow(run))).status, 0, run);
    const nested = flow('npm test\n        working-directory: server');
    assert.equal(check(repoWith({ ...nested, 'server/package.json': '{}' })).status, 0);
    says(refused(repoWith(nested)), /runs the script "test"/);
    const action = { '.github/actions/t/action.yml': 'runs:\n  steps:\n    - run: npm test\n' };
    says(refused(repoWith({ ...PLAYER, ...action })), /action\.yml runs the script "test"/);
    const fine = check(repoWith(flow('npm run test:all && npm start # npm test')));
    assert.equal(fine.status, 1, 'a comment after a command is still read');
    const live = check(repoWith(flow('npm start && node --test ipod.test.js')));
    assert.deepEqual(live.json.live, [{ kind: 'workflow', what: '.github/workflows/mine.yml' }]);

    const pkg = (/** @type {object} */ more) => ({
      ...PLAYER,
      'package.json': JSON.stringify({ type: 'module', ...more }),
    });
    const scripts = { test: 'node --test', all: 'npm test && echo done' };
    says(refused(repoWith(pkg({ scripts }))), /"all" runs "test"/);
    // Also one that is the factory's own, word for word: its settings come with it.
    for (const test of ['jest', 'vitest run', 'cross-env CI=1 jest --coverage'])
      says(
        refused(repoWith(pkg({ scripts: { test } }))),
        /the script "test" runs (?:jest|vitest), which/,
      );
  });

  it('names a dependency in two versions, and what pnpm or Prettier would take otherwise', () => {
    const pkg = (/** @type {object} */ more) => ({
      ...PLAYER,
      'package.json': JSON.stringify({ type: 'module', ...more }),
    });
    says(refused(repoWith(pkg({ devDependencies: { vitest: '^1.0.0' } }))), /vitest \^1\.0\.0/);
    says(refused(repoWith(pkg({ dependencies: { prettier: '2' } }))), /prettier 2, and/);
    says(refused(repoWith(pkg({ workspaces: ['libs/*'] }))), /"workspaces"/);
    says(refused(repoWith(pkg({ prettier: {} }))), /"prettier"/);
    says(refused(repoWith(pkg({ scripts: { test: 1 } }))), /a script that is not text/);
    says(refused(repoWith({ ...PLAYER, 'package.json': '{ nope' })), /package\.json can't be read/);
  });

  it('refuses the platforms that new-repo refuses, and names every problem at once', () => {
    const wrong = refused(repoWith(), { platform: ['--platforms', 'desktop'] });
    says(wrong, /desktop: the factory has no template/);
    const repo = repoWith({ ...PLAYER, 'yarn.lock': '', 'apps/x': '', '.prettierrc': '' });
    git(repo.dir, 'branch', 'develop');
    write(repo.dir, { 'ipod.js': '' });
    const all = refused(repo, { platform: ['--platforms', 'api'] });
    assert.equal(all.length, 6, all.join('\n'));
  });

  it('takes a repo without code for an extension', () => {
    /** @type {Record<string, string>[]} */
    const repos = [
      { 'README.md': '# Helper\n' },
      {
        'readme.txt': '',
        'LICENCE.md': '',
        '.gitignore': '*.tmp\n',
        '.gitattributes': '*.svg -text\n',
      },
    ];
    for (const files of repos) {
      const { status, json, stdout } = check(repoWith(files), { platform: EXTENSION });
      assert.equal(status, 0, stdout);
      assert.deepEqual(json.existing, []);
      for (const file of ['apps/extension/src/worker.ts', '.factory/operate/TRIAGE.md'])
        assert.ok(json.added.includes(file), file);
      for (const file of json.added) assert.doesNotMatch(file, /sentry|railway|^e2e\//i);
    }
  });

  it('refuses an extension in a repo with any other file, names them, and changes nothing', () => {
    says(
      refused(repoWith(), { platform: EXTENSION }),
      /can't be added to a repo that has code: .*This one has docs\/img\/front\.svg, .* and \d more$/,
    );
    for (const file of [
      'readme.js',
      'docs/README.md',
      '.prettierignore',
      'package.json',
      'LICENSE/x',
    ]) {
      const repo = repoWith({ 'README.md': '', [file]: '{}' });
      says(
        refused(repo, { platform: EXTENSION }),
        new RegExp(`This one has ${file.replace('.', '\\.')}$`),
      );
      const before = [snapshot(repo.dir), snapshot(repo.origin)];
      assert.equal(adopt(repo, [], { platform: EXTENSION }).status, 1);
      assert.deepEqual([snapshot(repo.dir), snapshot(repo.origin)], before, file);
    }
  });

  it('is not for a repo that is a product already', () => {
    says(
      refused(repoWith({ ...PLAYER, '.factory/product.json': '{}' })),
      /a factory product already/,
    );
  });

  it('guesses nothing when GitHub cannot be read', () => {
    const body = { message: 'Server Error' };
    for (const answers of [{ '': { status: 502, body } }]) {
      const out = check(repoWith(), { answers });
      assert.equal(out.status, 4, out.stdout);
      assert.equal(out.json.ok, false);
    }
    const gone = repoWith();
    git(gone.dir, 'remote', 'set-url', 'origin', `${gone.origin}x/octo/todo-app.git`);
    assert.equal(check({ ...gone }).status, 4);
  });

  it('refuses bad usage', () => {
    const repo = repoWith();
    assert.equal(check(repo, { platform: ['--platforms', 'mobile'] }).status, 2);
    assert.equal(check(repo, { platform: ['--platforms', 'web', '--stores', 'ios'] }).status, 2);
    assert.equal(check({ ...repo, intent: `${repo.dir}/none.md` }).status, 2);
    const bare = repoWith({ 'README.md': '' });
    for (const platform of [
      ['--platforms', 'extension'],
      ['--platforms', 'extension', '--sites', 'https://*.co.uk/*'],
      [...EXTENSION.slice(0, 4), '--permissions', 'tabs'],
      [...EXTENSION, '--stores', 'ios'],
      ['--platforms', 'web', '--sites', 'https://www.example.com/*'],
    ])
      assert.equal(check(bare, { platform }).status, 2, platform.join(' '));
  });
});

// @ts-check
// adopt-repo.mjs opens one PR into main for the owner to merge (R5.5, R5.10).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check } from 'prettier';
import { recorded } from '../fixtures/gh-rest/cloud.mjs';
import { PLAYER, adopt, git, removeAll, repoWith } from './harness.mjs';

after(removeAll);

const URL_OF = 'https://github.com/octo/todo-app/pull/7';
const OPENED = { 'POST /pulls': { number: 7, html_url: URL_OF } };
/** What GitHub says about a site built from a branch. */
const built = (/** @type {string} */ path, branch = 'main') => ({
  '/pages': { build_type: 'legacy', source: { branch, path } },
});
const PAGES = {
  ...built('/'),
  '': { ...recorded[''], default_branch: 'main', has_pages: true },
};
const REFUSED = { status: 403, body: { message: 'Resource not accessible by integration' } };

/** The PR that was opened. @param {ReturnType<typeof adopt>} out */
function opened(out) {
  const writes = out.github.writes();
  assert.equal(writes.length, 1, JSON.stringify(writes));
  assert.equal(writes[0][0], 'POST /pulls');
  return writes[0][1];
}

describe('the adoption PR', () => {
  it('pushes the branch and opens one PR into main', () => {
    const repo = repoWith();
    const out = adopt(repo, [], { answers: OPENED });
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.equal(out.json.pr, URL_OF);
    const pr = opened(out);
    assert.deepEqual([pr.base, pr.head, pr.draft], ['main', 'factory/adopt', false]);
    assert.equal(
      git(repo.origin, 'rev-parse', 'factory/adopt'),
      git(repo.dir, 'rev-parse', 'factory/adopt'),
    );
    assert.equal(git(repo.origin, 'rev-parse', 'main'), git(repo.dir, 'rev-parse', 'main'));
  });

  it('says what was added, merged and renamed, and what will be different', () => {
    const flow = { '.github/workflows/mine.yml': 'on: push\n' };
    const out = adopt(repoWith({ ...PLAYER, ...flow }), [], { answers: OPENED });
    const { body } = opened(out);
    for (const file of out.json.added) assert.ok(body.includes(`\`${file}\``), file);
    for (const text of [
      '`test` is now `original:test`. If a host outside GitHub',
      '**Any that runs on a push to `main`, such as a deploy or a publish, runs when you merge.**',
      "your existing tests aren't part of `ci`",
      'every change to it needs a PR with a green `ci`',
      '`.github/workflows/mine.yml`',
      '**Only you merge it.**',
      '/factory:start --continue',
      'The same goes for files you add beside it later',
      '`npm run original:test` runs yours',
    ])
      assert.ok(body.includes(text), text);
    assert.doesNotMatch(body, /GitHub Pages|undefined|\n\n\n/);
    // A repo with nothing to rename or merge.
    const bare = opened(adopt(repoWith({ 'README.md': '# Mine\n' }), [], { answers: OPENED })).body;
    assert.match(bare, /No existing file changes/);
    assert.doesNotMatch(bare, /Renamed scripts|Your workflows|original:test|undefined/);
  });

  it("keeps the factory's files out of a site that Jekyll builds", async () => {
    const repo = repoWith();
    const out = adopt(repo, [], { answers: { ...OPENED, ...PAGES } });
    assert.ok(out.json.added.includes('_config.yml'));
    const config = git(repo.dir, 'show', 'factory/adopt:_config.yml');
    assert.ok(await check(`${config}\n`, { parser: 'yaml' }));
    const lines = [...config.matchAll(/^ {2}- (.+)$/gm)].map((m) => m[1]);
    assert.ok(lines.includes('node_modules/') && lines.includes('vendor/bundle/'), 'the defaults');
    // Jekyll's own rule: a folder ends with a slash, and a path that starts with an entry is out.
    const served = (/** @type {string} */ file) =>
      !/(?:^|\/)[._]/.test(file) && !lines.some((line) => file.startsWith(line));
    for (const file of out.json.added) assert.ok(!served(file), file);
    for (const file of ['spec/SPEC.md', 'tasks/plan.md', 'docs/adr/0002-x.md', 'CHANGELOG.md'])
      assert.ok(!served(file), file);
    for (const file of Object.keys(PLAYER)) assert.ok(served(file), file);
    assert.match(opened(out).body, /GitHub Pages serves this repo\. There is no `_config\.yml`/);
  });

  it('leaves a _config.yml or .nojekyll alone, and says what that means', () => {
    const answers = { ...OPENED, ...PAGES };
    const own = adopt(repoWith({ ...PLAYER, '_config.yml': 'title: Mine\n' }), [], { answers });
    assert.ok(!own.json.added.includes('_config.yml'));
    assert.match(
      opened(own).body,
      /add these lines under `exclude:` there, on `main`\.[\s\S]*\n {2}- apps\/\n/,
    );
    const all = adopt(repoWith({ ...PLAYER, '.nojekyll': '' }), [], { answers });
    assert.ok(!all.json.added.includes('_config.yml'));
    assert.match(opened(all).body, /has a `\.nojekyll`, so GitHub serves every file/);
  });

  it('says what holds for the way GitHub builds the site', () => {
    const of = (
      /** @type {object} */ pages,
      /** @type {Record<string, string>} */ files = PLAYER,
    ) => {
      const out = adopt(repoWith(files), [], { answers: { ...OPENED, ...PAGES, ...pages } });
      assert.equal(out.status, 0, out.stdout);
      const added = out.json.added.filter((/** @type {string} */ f) => f.endsWith('_config.yml'));
      return { added, body: opened(out).body };
    };
    const kept = /keeps the new files out of the site/;
    const docs = of(built('/docs'));
    assert.deepEqual(docs.added, ['docs/_config.yml']);
    assert.match(docs.body, /There is no `docs\/_config\.yml`/);
    const theirs = of(built('/docs'), { ...PLAYER, 'docs/_config.yml': 'title: Mine\n' });
    assert.deepEqual(theirs.added, []);
    assert.match(
      theirs.body,
      /Its `docs\/_config\.yml` stays[\s\S]*exclude:[\s\S]*\n {2}- adr\/\n/,
    );

    const other = of(built('/', 'gh-pages'));
    assert.deepEqual(other.added, []);
    assert.match(other.body, /built from the branch `gh-pages`/);
    const flow = '.github/workflows/site.yml';
    const uses = 'on: push\njobs:\n  a:\n    steps:\n      - uses: actions/deploy-pages@v4\n';
    // Asked of GitHub, and seen in the workflow when a session may not ask.
    for (const pages of [{ build_type: 'workflow' }, REFUSED]) {
      const { added, body } = of({ '/pages': pages }, { ...PLAYER, [flow]: uses });
      assert.deepEqual(added, []);
      assert.match(body, /A workflow of yours publishes it, and decides when/);
      assert.doesNotMatch(body, kept);
    }
    const unknown = of({ '/pages': REFUSED });
    assert.deepEqual(unknown.added, ['_config.yml']);
    assert.match(
      unknown.body,
      /couldn't be read, so look under Settings[^\n]*There is no `_config/,
    );
  });

  it('names packages with install scripts from the branch, in a clone that has only main', () => {
    const repo = repoWith();
    assert.equal(adopt(repo, [], { answers: { 'POST /pulls': REFUSED } }).status, 4);
    git(repo.dir, 'switch', '-q', 'factory/adopt');
    const file = join(repo.dir, 'pnpm-workspace.yaml');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n# mine\nallowBuilds:\n  'sharp': true\n`);
    git(repo.dir, 'commit', '-q', '-am', 'Mine');
    git(repo.dir, 'push', '-q', 'origin', 'factory/adopt');
    const dir = `${repo.dir}-single`;
    git(repo.dir, 'clone', '-q', '--single-branch', repo.origin, dir);
    const out = adopt({ dir, intent: repo.intent }, [], { answers: OPENED });
    assert.equal(out.status, 0, out.stdout);
    assert.match(opened(out).body, /`sharp`/);
  });

  it('goes on from there when GitHub refused the push or the PR, and never opens a second', () => {
    const repo = repoWith();
    const hook = join(repo.origin, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho "protected" >&2\nexit 1\n', { mode: 0o755 });
    const unpushed = adopt(repo, [], { answers: OPENED });
    assert.equal(unpushed.status, 4);
    assert.match(unpushed.json.error, /couldn't be pushed: .*protected/s);
    assert.equal(unpushed.json.branch, 'factory/adopt');
    assert.deepEqual(unpushed.github.writes(), []);
    writeFileSync(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    const unopened = adopt(repo, [], { answers: { 'POST /pulls': REFUSED } });
    assert.equal(unopened.status, 4);
    assert.match(unopened.json.error, /Resource not accessible/);
    const sha = git(repo.origin, 'rev-parse', 'factory/adopt');

    const again = adopt(repo, [], { answers: OPENED });
    assert.equal(again.status, 0, again.stdout);
    assert.equal(again.json.pr, URL_OF);
    assert.equal(git(repo.origin, 'rev-parse', 'factory/adopt'), sha, 'the same commit');

    const pull = recorded['/pulls'][0];
    const open = {
      ...{ ...pull, number: 7, state: 'open', merged_at: null, html_url: URL_OF },
      head: { ...pull.head, ref: 'factory/adopt' },
    };
    const third = adopt(repo, [], { answers: { ...OPENED, '/pulls': [open] } });
    assert.equal(third.status, 0, third.stdout);
    assert.equal(third.json.pr, URL_OF);
    assert.deepEqual(third.github.writes(), []);
  });

  it('no script or skill merges it', () => {
    const root = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
    for (const folder of ['scripts', 'skills/start', 'skills/resume', 'agents'])
      for (const file of readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })) {
        if (!/\.(?:mjs|md)$/.test(file)) continue;
        const text = readFileSync(join(root, folder, file), 'utf8');
        if (text.includes('factory/adopt')) assert.doesNotMatch(text, /pr merge|\/merge\b/, file);
      }
  });
});

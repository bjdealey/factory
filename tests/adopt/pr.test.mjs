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
const PAGES = { '': { ...recorded[''], default_branch: 'main', has_pages: true } };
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
      "your existing tests aren't part of `ci`",
      'every change to it needs a PR with a green `ci`',
      '`.github/workflows/mine.yml`',
      '**Only you merge it.**',
      '/factory:start --continue',
    ])
      assert.ok(body.includes(text), text);
    assert.doesNotMatch(body, /GitHub Pages|undefined|\n\n\n/);
    // A repo with nothing to rename or merge.
    const bare = opened(adopt(repoWith({ 'README.md': '# Mine\n' }), [], { answers: OPENED })).body;
    assert.match(bare, /No existing file changes/);
    assert.doesNotMatch(bare, /Renamed scripts|Your workflows|undefined/);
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
    assert.match(opened(out).body, /GitHub Pages serves this repo\. It has no `_config\.yml`/);
  });

  it('leaves a _config.yml or .nojekyll alone, and says what that means', () => {
    const answers = { ...OPENED, ...PAGES };
    const own = adopt(repoWith({ ...PLAYER, '_config.yml': 'title: Mine\n' }), [], { answers });
    assert.ok(!own.json.added.includes('_config.yml'));
    assert.match(opened(own).body, /add these lines under `exclude:`[\s\S]*\n {2}- apps\/\n/);
    const all = adopt(repoWith({ ...PLAYER, '.nojekyll': '' }), [], { answers });
    assert.ok(!all.json.added.includes('_config.yml'));
    assert.match(opened(all).body, /has a `\.nojekyll`, so Pages serves every file/);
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

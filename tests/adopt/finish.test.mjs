// @ts-check
// adopt-repo.mjs --finish (R5.6): after the owner's merge, on real git repos.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cloud, recorded } from '../fixtures/gh-rest/cloud.mjs';
import { EXTENSION, adopt, git, removeAll, repoWith, write } from './harness.mjs';

after(removeAll);

const SCRIPT = fileURLToPath(
  new URL('../../plugins/factory/scripts/adopt-repo.mjs', import.meta.url),
);
const LABELS = JSON.parse(
  readFileSync(
    new URL('../../plugins/factory/templates/common/labels.json', import.meta.url),
    'utf8',
  ),
);
const BRANCH = 'factory/adopt';

/**
 * An adopted repo whose PR the owner merged on GitHub, in one of its three ways.
 * @param {'merge' | 'squash' | 'rebase'} how
 * @param {{ onBranch?: (dir: string) => void, extension?: boolean }} [options]  the owner's own commit on the PR's branch
 */
function merged(how, { onBranch, extension } = {}) {
  const repo = extension ? repoWith({ 'README.md': '# Mine\n' }) : repoWith();
  assert.equal(adopt(repo, [], extension ? { platform: EXTENSION } : {}).status, 0);
  const owner = `${repo.dir}-owner`;
  git(repo.dir, 'clone', '-q', repo.origin, owner);
  git(owner, 'config', 'user.name', 'Owner');
  git(owner, 'config', 'user.email', 'owner@example.test');
  const commit = (/** @type {string} */ message) => {
    git(owner, 'add', '-A');
    git(owner, 'commit', '-q', '-m', message);
  };
  if (onBranch) {
    git(owner, 'switch', '-q', BRANCH);
    onBranch(owner);
    commit('Mine');
    git(owner, 'push', '-q', 'origin', BRANCH);
    git(owner, 'switch', '-q', 'main');
  }
  // main has moved on since the PR was opened.
  write(owner, { 'between.js': 'export {}\n' });
  commit('Between');
  if (how === 'merge') git(owner, 'merge', '-q', '--no-ff', '-m', 'Merge', `origin/${BRANCH}`);
  if (how === 'squash') {
    git(owner, 'merge', '-q', '--squash', `origin/${BRANCH}`);
    commit('Add the factory (#7)');
  }
  if (how === 'rebase') git(owner, 'cherry-pick', `main~1..origin/${BRANCH}`);
  const merge = git(owner, 'rev-parse', 'HEAD');
  git(owner, 'push', '-q', 'origin', 'main');
  return { ...repo, owner, merge, commit };
}

/** A new session's clone. @param {{ origin: string }} repo @param {string[]} flags */
function session({ origin }, ...flags) {
  const dir = `${origin}-session`;
  rmSync(dir, { recursive: true, force: true });
  git(join(origin, '..'), 'clone', '-q', ...flags, pathToFileURL(origin).href, dir);
  return dir;
}

/** @param {object} more */
const pull = (more) => {
  const [one] = recorded['/pulls'];
  return {
    ...{ ...one, number: 7, state: 'closed', merged_at: '2026-12-30T10:00:00Z' },
    ...{ head: { ...one.head, ref: BRANCH }, base: { ...one.base, ref: 'main' } },
    ...more,
  };
};

/** @param {string} dir @param {string} merge @param {Record<string, unknown>} [answers] */
function finish(dir, merge, answers = {}) {
  const github = cloud({
    '': { ...recorded[''], default_branch: 'main', has_pages: false },
    '/pulls': [pull({ merge_commit_sha: merge })],
    '/labels': [],
    'POST /labels': {},
    ...answers,
  });
  const r = spawnSync(process.execPath, [SCRIPT, '--finish'], {
    ...{ cwd: dir, encoding: 'utf8', env: github.env },
  });
  assert.ok(r.stdout, r.stderr);
  return { status: r.status, json: JSON.parse(r.stdout), github };
}

/** One refusal, before anything is made. @param {ReturnType<typeof finish>} out @param {{ origin: string }} repo @param {RegExp} says */
function refused(out, repo, says) {
  assert.equal(out.status, 1, JSON.stringify(out.json));
  assert.match(out.json.problems[0].problem, says);
  assert.ok(out.json.problems[0].fix);
  assert.deepEqual(out.github.writes(), []);
  assert.equal(git(repo.origin, 'branch', '--list', 'develop'), '');
}

describe('adopt-repo --finish', () => {
  it('makes develop, the labels and the ledger for an extension', () => {
    const { merge, ...repo } = merged('merge', { extension: true });
    const dir = session(repo);
    const { status, json } = finish(dir, merge);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(git(repo.origin, 'rev-parse', 'develop'), merge);
    assert.ok(json.labels.includes('area:extension'));
    const ledger = JSON.parse(readFileSync(join(dir, '.factory', 'ledger.json'), 'utf8'));
    assert.deepEqual(ledger.platforms, ['extension']);
  });

  for (const how of /** @type {const} */ (['merge', 'squash', 'rebase']))
    it(`makes develop, the labels and the ledger after a ${how}, in a full and a shallow clone`, () => {
      const extra = (/** @type {string} */ dir) => write(dir, { 'apps/mine.md': 'x\n' });
      const repo = merged(how, { onBranch: extra });
      // An edit of the site after the merge isn't a loss.
      write(repo.owner, { 'ipod.js': 'export const volume = () => 1\n' });
      repo.commit('Later');
      git(repo.owner, 'push', '-q', 'origin', 'main');
      const main = git(repo.origin, 'rev-parse', 'main');

      const dir = session(repo, '--depth', '1');
      const { status, json, github } = finish(dir, repo.merge);
      assert.equal(status, 0, JSON.stringify(json));
      assert.deepEqual([json.develop, json.ledger, json.warnings], ['made', 'made', []]);
      assert.equal(git(repo.origin, 'rev-parse', 'develop'), main);
      assert.deepEqual(
        github.writes().map(([, sent]) => sent),
        LABELS,
      );
      const ledger = JSON.parse(readFileSync(join(dir, '.factory', 'ledger.json'), 'utf8'));
      assert.equal(ledger.stage, 'define');
      assert.equal(git(dir, 'status', '--porcelain'), '');

      // Again, in another new session.
      const full = session(repo);
      const again = finish(full, repo.merge, { '/labels': LABELS });
      assert.equal(again.status, 0, JSON.stringify(again.json));
      assert.deepEqual([again.json.develop, again.json.labels], ['there', []]);
      assert.deepEqual(again.github.writes(), []);
      assert.equal(finish(full, repo.merge, { '/labels': LABELS }).json.ledger, 'there');
    });

  for (const how of /** @type {const} */ (['merge', 'rebase']))
    it(`names a file that a ${how} changed or removed, until main has it back`, () => {
      const repo = merged(how, {
        onBranch: (dir) => {
          write(dir, { 'ipod.js': 'broken\n' });
          rmSync(join(dir, 'serve.py'));
        },
      });
      const out = finish(session(repo), repo.merge);
      refused(out, repo, /had to keep: ipod\.js, serve\.py$/);
      const from = /in (\w{7}),/.exec(out.json.problems[0].fix)?.[1] ?? '';
      git(repo.owner, 'checkout', '-q', from, '--', 'ipod.js', 'serve.py');
      repo.commit('Back');
      git(repo.owner, 'push', '-q', 'origin', 'main');
      assert.equal(finish(session(repo), repo.merge).status, 0);
    });

  it('finds a loss after a rebase, wherever a shallow clone starts', () => {
    const repo = merged('rebase', {
      onBranch: (dir) => {
        write(dir, { 'ipod.js': 'broken\n' });
        git(dir, 'commit', '-q', '-am', 'First');
        write(dir, { 'apps/mine.md': 'x\n' });
      },
    });
    for (const depth of ['1', '2', '3', '4'])
      refused(finish(session(repo, '--depth', depth), repo.merge), repo, /had to keep: ipod\.js$/);
  });

  it('refuses a PR that is open, closed, missing or merged elsewhere', () => {
    const repo = merged('merge');
    const dir = session(repo);
    const base = { ...recorded['/pulls'][0].base, ref: 'develop' };
    for (const [prs, says] of /** @type {[object[], RegExp][]} */ ([
      [[pull({ state: 'open', merged_at: null })], /isn't merged yet: https:/],
      [[pull({ merged_at: null })], /closed without merging/],
      [[pull({ base, merge_commit_sha: repo.merge })], /merged into develop, not main/],
      [[], /no PR adds the factory/],
    ]))
      refused(finish(dir, repo.merge, { '/pulls': prs }), repo, says);
  });

  it('refuses a checkout without the merge, and a develop that is not its own', () => {
    const repo = merged('merge');
    refused(finish(repo.dir, repo.merge), repo, /doesn't have the merge yet/);
    git(repo.owner, 'push', '-q', 'origin', 'main~2:refs/heads/develop');
    const { status, json, github } = finish(session(repo), repo.merge);
    assert.equal(status, 1);
    assert.match(json.problems[0].problem, /develop branch that doesn't have the factory/);
    assert.deepEqual(github.writes(), []);
  });

  it('warns when GitHub Pages failed to build the merge, and guesses nothing', () => {
    const repo = merged('merge');
    const site = { '': { ...recorded[''], default_branch: 'main', has_pages: true } };
    const run = (/** @type {string} */ conclusion) => ({
      '/actions/runs': {
        workflow_runs: [
          {
            ...{ name: 'pages build and deployment', status: 'completed', conclusion },
            html_url: 'https://github.com/octo/todo-app/actions/runs/1',
          },
        ],
      },
    });
    const dir = session(repo);
    const warnings = (/** @type {object} */ answers) =>
      finish(dir, repo.merge, { ...site, ...answers }).json.warnings;
    assert.match(warnings(run('failure'))[0], /failed to build the merge/);
    assert.deepEqual(warnings(run('success')), []);
    const unread = { '/actions/runs': { status: 502, body: { message: 'Server Error' } } };
    assert.match(warnings(unread)[0], /couldn't be read/);
  });

  it('exits 4 when GitHub cannot be read or refuses, and goes on from there', () => {
    const repo = merged('merge');
    const dir = session(repo);
    const down = { status: 502, body: { message: 'Server Error' } };
    assert.equal(finish(dir, repo.merge, { '/pulls': down }).status, 4);
    assert.equal(finish(dir, repo.merge, { 'POST /labels': down }).status, 4);
    assert.ok(!existsSync(join(dir, '.factory', 'ledger.json')));
    assert.deepEqual(finish(dir, repo.merge).json.develop, 'there');
  });
});

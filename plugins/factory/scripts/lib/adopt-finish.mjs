// @ts-check
// After the owner merged the adoption PR: check that nothing of theirs was lost, then make what Define
// needs (spec/interfaces.md, "scripts/adopt-repo.mjs"). Safe to run again.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ADOPT_BRANCH, MERGED, gitIn } from './adopt.mjs';
import { GitHubUnavailableError, ghJson, ghRun } from './gh.mjs';
import { originRepo } from './gh-rest.mjs';
import { PLUGIN_ROOT } from './plugin.mjs';
import { PRODUCT_FILE } from './product.mjs';

/** @typedef {import('./adopt.mjs').Problem} Problem */
/** @typedef {{ sha: string, develop: 'made' | 'there', labels: string[], ledger: 'made' | 'there', warnings: string[] }} Finished */

/**
 * @param {string} dir
 * @param {{ env?: NodeJS.ProcessEnv }} [options]
 * @returns {{ problems: Problem[], done?: Finished }}
 */
export function finishAdoption(dir, { env: given = process.env } = {}) {
  const env = { ...given };
  delete env.FACTORY_DIR; // the ledger belongs to this repo
  const no = (/** @type {string} */ problem, /** @type {string} */ fix) => ({
    problems: [{ problem, fix }],
  });
  const top = gitIn(dir, ['rev-parse', '--show-toplevel'], { env });
  if (!top.ok) return no("this folder isn't a git repo", 'run this in a clone of the repo');
  const root = top.out.trim();
  const git = (/** @type {string[]} */ ...args) => gitIn(root, args, { env });
  /** For what only GitHub can refuse. @param {string[]} args */
  const remote = (...args) => {
    const r = git(...args);
    if (!r.ok) throw new GitHubUnavailableError(`git ${args[0]} failed: ${r.err}`);
    return r.out;
  };

  const { full_name: name, has_pages: hasPages } = ghJson(
    ['api', `repos/${originRepo(root, env)}`],
    { cwd: root, env },
  );
  const [pr] = ghJson(
    [
      'pr',
      'list',
      '--repo',
      name,
      '--head',
      ADOPT_BRANCH,
      '--state',
      'all',
      '--json',
      'number,state,isCrossRepository,baseRefName,mergeCommit,url',
    ],
    { cwd: root, env },
  )
    .filter((/** @type {any} */ p) => !p.isCrossRepository)
    .sort((/** @type {any} */ a, /** @type {any} */ b) => b.number - a.number);
  if (!pr) return no('no PR adds the factory to this repo', 'run /factory:start "<idea>"');
  if (pr.state === 'OPEN')
    return no(
      `the PR that adds the factory isn't merged yet: ${pr.url}`,
      'merge it, then try again',
    );
  if (pr.state !== 'MERGED')
    return no(
      `the PR that adds the factory was closed without merging: ${pr.url}`,
      `reopen it, or delete the branch ${ADOPT_BRANCH} on GitHub to start again`,
    );
  if (pr.baseRefName !== 'main')
    return no(
      `the PR that adds the factory was merged into ${pr.baseRefName}, not main: ${pr.url}`,
      `get ${pr.baseRefName} into main, or delete the branch ${ADOPT_BRANCH} on GitHub to start again`,
    );

  const merge = String(pr.mergeCommit.oid);
  const quiet = ['--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules'];
  const refs = ['origin', '+refs/heads/main:refs/remotes/origin/main'];
  remote('fetch', ...quiet, ...refs);
  const has = (/** @type {string} */ rev) =>
    git('rev-parse', '--verify', '--quiet', `${rev}^{commit}`).ok;
  // A shallow clone, which a cloud session has, may start after the merge.
  const shallow = git('rev-parse', '--is-shallow-repository').out.trim() === 'true';
  if (shallow && (!has(merge) || !has(`${merge}^`)))
    remote('fetch', ...quiet, '--unshallow', ...refs);
  if (!has(merge)) remote('fetch', ...quiet, '--refmap=', 'origin', merge);
  if (!has(`${merge}^`))
    return no(
      `the merge ${merge.slice(0, 7)} has no commit before it to compare with`,
      'look at main',
    );

  /** @param {string} at @returns {Map<string, string>} */
  const files = (at) => {
    const lines = remote('ls-tree', '-r', '-z', '--full-tree', at).split('\0').filter(Boolean);
    return new Map(lines.map((line) => [line.slice(line.indexOf('\t') + 1), line.split('\t')[0]]));
  };
  // After a rebase, the commits of the PR stand one by one on main: go back to before the first.
  let parent = `${merge}^`;
  let before = files(parent);
  while (before.has(PRODUCT_FILE)) {
    if (!has(`${parent}^`)) {
      // This clone may start in the middle of them.
      if (git('rev-parse', '--is-shallow-repository').out.trim() !== 'true')
        return no("main has had the factory's settings from its first commit", 'look at main');
      remote('fetch', ...quiet, '--unshallow', ...refs);
      if (!has(`${parent}^`)) continue;
    }
    parent += '^';
    before = files(parent);
  }
  const main = remote('rev-parse', 'refs/remotes/origin/main').trim();
  const [after, now] = [files(merge), files(main)];
  if (!now.has(PRODUCT_FILE))
    return no("main doesn't have the factory's settings any more", 'see what took them out');
  const lost = [...before].filter(
    ([file, blob]) => !MERGED.includes(file) && after.get(file) !== blob && now.get(file) !== blob,
  );
  if (lost.length) {
    const from = git('rev-parse', parent).out.trim();
    return no(
      `the merge changed or removed files that it had to keep: ${lost.map(([file]) => file).join(', ')}`,
      `put them back on main as they were in ${from.slice(0, 7)}, then try again. After that you can change them as you like`,
    );
  }
  if (!existsSync(join(root, PRODUCT_FILE)))
    return no(
      "this checkout doesn't have the merge yet",
      'get the newest main here (git switch main, then git pull), then start a new session here and run /factory:start --continue',
    );

  // Everything holds, so now make what's missing.
  const heads = remote('ls-remote', '--heads', 'origin', 'refs/heads/develop');
  if (heads) {
    remote('fetch', ...quiet, 'origin', '+refs/heads/develop:refs/remotes/origin/develop');
    if (!git('merge-base', '--is-ancestor', merge, 'refs/remotes/origin/develop').ok)
      return no(
        "there is a develop branch that doesn't have the factory in it",
        'rename it on GitHub, then try again',
      );
  } else {
    remote(
      'push',
      '-q',
      '--no-verify',
      '--no-recurse-submodules',
      'origin',
      `${main}:refs/heads/develop`,
    );
    git('update-ref', 'refs/remotes/origin/develop', main);
  }
  const labels = makeLabels(name, JSON.parse(remote('show', `${main}:labels.json`)), root, env);
  const ledger = existsSync(join(root, '.factory', 'ledger.json'));
  if (!ledger) {
    const settings = JSON.parse(remote('show', `${main}:${PRODUCT_FILE}`));
    const init = ['init', '--product', settings.name, '--repo', name];
    execFileSync(
      process.execPath,
      [
        join(PLUGIN_ROOT, 'scripts', 'ledger.mjs'),
        ...init,
        '--platforms',
        settings.platforms.join(),
      ],
      { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  }
  return {
    problems: [],
    done: {
      sha: main,
      develop: heads ? 'there' : 'made',
      labels,
      ledger: ledger ? 'there' : 'made',
      warnings: hasPages ? pagesWarning(name, merge, root, env) : [],
    },
  };
}

/**
 * Makes the labels that aren't there as they should be, and returns their names.
 * @param {string} repo
 * @param {{ name: string, color: string, description: string }[]} wanted
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 */
function makeLabels(repo, wanted, cwd, env) {
  const there = new Map();
  for (let page = 1; ; page += 1) {
    const some = ghJson(['api', `repos/${repo}/labels?per_page=100&page=${page}`], { cwd, env });
    for (const label of some) there.set(label.name.toLowerCase(), label);
    if (some.length < 100) break;
  }
  const missing = wanted.filter(({ name, color, description }) => {
    const label = there.get(name.toLowerCase());
    return (
      label?.color.toLowerCase() !== color.toLowerCase() ||
      (label.description ?? '') !== description
    );
  });
  for (const { name, color, description } of missing)
    ghRun(
      [
        'label',
        'create',
        name,
        '--color',
        color,
        '--description',
        description,
        '--force',
        '--repo',
        repo,
      ],
      { cwd, env },
    );
  return missing.map(({ name }) => name);
}

/** What to say about GitHub Pages' build of the merge. @param {string} repo @param {string} sha @param {string} cwd @param {NodeJS.ProcessEnv} env */
function pagesWarning(repo, sha, cwd, env) {
  const look = `look at the site, and at https://github.com/${repo}/actions`;
  let runs;
  try {
    runs = ghJson(['api', `repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`], { cwd, env });
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    return [`whether GitHub Pages built the merge couldn't be read: ${look}`];
  }
  const run = runs.workflow_runs.find((/** @type {any} */ r) =>
    /^pages.build.*deployment$/i.test(r.name ?? ''),
  );
  if (run && run.status !== 'completed')
    return [`GitHub Pages is still building the merge: ${look}`];
  return run && ['failure', 'timed_out', 'startup_failure'].includes(run.conclusion)
    ? [`GitHub Pages failed to build the merge, so the site is as it was before: ${run.html_url}`]
    : [];
}

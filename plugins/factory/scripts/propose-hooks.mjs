#!/usr/bin/env node
// @ts-check
// Opens a PR into develop that replaces a product's .factory/hooks with this plugin's guard and
// quality gate, for a cloud session, where the owner has no terminal to run update-hooks.mjs in.
//
// Claude may run it when the owner asks. It can't weaken the guard that's on: the commit is made
// without touching the checkout, and nothing changes until the PR is merged. That's for the owner:
// merge-pr.mjs refuses a PR that changes the hooks, and the release PR names every such file.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { ghJson, ghRun } from './lib/gh.mjs';
import { GUARD_DIR, compareVersions, readVersion } from './lib/hooks.mjs';

const HOOKS = '.factory/hooks';

/** @param {string} text */
const say = (text) => process.stdout.write(`${text}\n`);

/** @param {string} cwd @param {string} index a scratch index, so the checkout's own stays as it is */
function gitIn(cwd, index) {
  /** @param {string[]} args @param {string} [input] */
  return (args, input) => {
    const env = { ...process.env, GIT_INDEX_FILE: index };
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env, input });
    if (r.status !== 0) {
      throw new Error(`git ${args[0]} failed: ${(r.stderr || '').trim().split('\n')[0]}`);
    }
    return r.stdout.trim();
  };
}

function main() {
  if (process.argv.length > 2) {
    process.stderr.write('usage: node propose-hooks.mjs   (in the product repo)\n');
    return 2;
  }
  const scratch = mkdtempSync(join(tmpdir(), 'factory-hooks-'));
  try {
    const cwd = process.cwd();
    const git = gitIn(cwd, join(scratch, 'index'));
    const want = readVersion(GUARD_DIR);
    if (!want) throw new Error("this plugin's guard has no version");
    git(['fetch', '-q', 'origin', '+refs/heads/develop:refs/remotes/origin/develop']);
    git(['read-tree', 'origin/develop']);
    if (!git(['ls-files', '--', `${HOOKS}/guard.mjs`])) {
      throw new Error(`develop has no ${HOOKS}/guard.mjs: this isn't a factory product`);
    }
    const have = git(['ls-files', '--', `${HOOKS}/VERSION`])
      ? git(['show', `origin/develop:${HOOKS}/VERSION`])
      : '';
    if (have && compareVersions(have, want) > 0) {
      throw new Error(`develop's hooks are ${have}, newer than this plugin's ${want}`);
    }

    git(['rm', '-r', '-q', '-f', '--cached', '--', HOOKS]);
    for (const entry of readdirSync(GUARD_DIR, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      const path = `${HOOKS}/${relative(GUARD_DIR, file).split(sep).join('/')}`;
      const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      const blob = git(['hash-object', '-w', '--stdin'], text);
      git(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`]);
    }
    const tree = git(['write-tree']);
    if (tree === git(['rev-parse', 'origin/develop^{tree}'])) {
      say(`develop already has guard hooks ${want}; nothing to do.`);
      return 0;
    }

    const branch = `chore/factory-hooks-v${want}`;
    const open = ghJson(
      ['pr', 'list', '--head', branch, '--base', 'develop', '--state', 'open', '--json', 'url'],
      { cwd },
    );
    if (open.length) {
      say(`The PR is open already: ${open[0].url}`);
      return 0;
    }
    const title = `chore: factory guard hooks v${want}`;
    const body = `Replaces \`${HOOKS}\` (${have || 'no version'}) with the factory plugin's guard and quality gate ${want}.\n\n**The owner merges this one**, as it changes what stops Claude. It takes effect in sessions on \`main\` with the next release.`;
    const commit = git(['commit-tree', tree, '-p', 'origin/develop', '-m', title]);
    // A branch left from an earlier try is refused here, never overwritten.
    git(['push', '-q', 'origin', `${commit}:refs/heads/${branch}`]);
    const url = ghRun(
      ['pr', 'create', '--base', 'develop', '--head', branch, '--title', title, '--body', body],
      { cwd },
    ).trim();
    say(`Guard hooks ${have || 'without a version'} → ${want}: ${url}`);
    say('The owner merges it into develop; it reaches main with the next release.');
    return 0;
  } catch (err) {
    process.stderr.write(`propose-hooks failed: ${err instanceof Error ? err.message : err}\n`);
    return 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

process.exitCode = main();

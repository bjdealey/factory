#!/usr/bin/env node
// @ts-check
// Replaces a product repo's .factory/hooks with this plugin's guard and quality gate
// (SPEC-bootstrap), on a chore/factory-hooks-v<version> branch from origin/develop, and opens
// a PR into develop. Run it yourself, in your own terminal: the guard stops Claude changing
// its own files (rule D9). With --no-pr it only copies the files into the current checkout.
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ghRun } from './lib/gh.mjs';
import { hooksStatus, installHooks } from './lib/hooks.mjs';
import { trackAllBranches } from './lib/origin.mjs';

const USAGE = `usage: node update-hooks.mjs [<repo folder>] [--no-pr]   (default: the current folder)
  --no-pr  only copy the files into this checkout; commit them yourself
exit codes: 0 updated or already current, 1 failed, 2 bad usage`;

class Failure extends Error {}

/**
 * @param {string[]} args
 * @param {string} cwd
 */
function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Failure(
      `git ${args[0]} failed: ${(r.stderr || r.stdout || '').trim().split('\n')[0]}`,
    );
  }
  return r.stdout.trim();
}

/** @param {string} text */
const say = (text) => process.stdout.write(`${text}\n`);

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { 'no-pr': { type: 'boolean' } },
    });
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n${USAGE}\n`);
    return 2;
  }
  if (parsed.positionals.length > 1) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const start = resolve(parsed.positionals[0] ?? '.');
  let root;
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: start,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    process.stderr.write(`${start} isn't inside a git repo\n`);
    return 1;
  }

  try {
    if (parsed.values['no-pr']) {
      const before = hooksStatus(root);
      if (before.state === 'current') {
        say(`.factory/hooks in ${root} is already current (${before.have}).`);
        return 0;
      }
      if (before.state === 'ahead') throw new Failure(ahead(before.have, before.want));
      const version = installHooks(root);
      say(
        `Guard hooks in ${root}: ${before.have ?? 'not installed'} → ${version}. Commit .factory/hooks yourself.`,
      );
      return 0;
    }

    if (git(['status', '--porcelain'], root)) {
      throw new Failure('the working tree has changes: commit or stash them first, or use --no-pr');
    }
    const from = git(['rev-parse', '--abbrev-ref', 'HEAD'], root);
    trackAllBranches(root);
    git(['fetch', '-q', 'origin', 'develop'], root);
    const want = hooksStatus(root).want;
    const branch = `chore/factory-hooks-v${want}`;
    git(['switch', '-q', '-c', branch, 'origin/develop'], root);
    let switched = true;
    try {
      const before = hooksStatus(root);
      if (before.state === 'current' || before.state === 'ahead') {
        git(['switch', '-q', from], root);
        switched = false;
        git(['branch', '-q', '-D', branch], root);
        if (before.state === 'ahead') throw new Failure(ahead(before.have, before.want));
        say(`develop already has guard hooks ${before.have}; nothing to do.`);
        return 0;
      }
      const version = installHooks(root);
      git(['add', '--all', '.factory/hooks'], root);
      git(
        [
          'commit',
          '-q',
          '-m',
          `chore: factory guard hooks v${version}`,
          '-m',
          `Replaces .factory/hooks (${before.have ?? 'not installed'}) with the factory plugin's guard ${version}, using scripts/update-hooks.mjs.`,
        ],
        root,
      );
      git(['push', '-q', '-u', 'origin', branch], root);
      const url = ghRun(
        [
          'pr',
          'create',
          '--base',
          'develop',
          '--head',
          branch,
          '--title',
          `chore: factory guard hooks v${version}`,
          '--body',
          `Updates the repo's copy of the factory guard and quality gate from ${before.have ?? 'none'} to ${version}. Created by \`update-hooks.mjs\`, run by the repo owner.`,
        ],
        { cwd: root },
      ).trim();
      say(`Guard hooks ${before.have ?? 'not installed'} → ${version}: ${url}`);
      say('Merge it into develop like any other change; it reaches main with the next release.');
      return 0;
    } finally {
      if (switched) spawnSync('git', ['switch', '-q', from], { cwd: root });
    }
  } catch (err) {
    process.stderr.write(`update-hooks failed: ${err instanceof Error ? err.message : err}\n`);
    return 1;
  }
}

/**
 * @param {string | null} have
 * @param {string | null} want
 */
function ahead(have, want) {
  return `.factory/hooks is ${have}, newer than this plugin's ${want}. Update the plugin first: claude plugin update factory@factory`;
}

process.exitCode = main(process.argv.slice(2));

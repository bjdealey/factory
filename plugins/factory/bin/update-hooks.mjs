#!/usr/bin/env node
// @ts-check
// Replaces a product repo's .factory/hooks with this plugin's guard and quality gate
// (SPEC-bootstrap). Run it yourself, in your own terminal: the guard stops Claude changing its
// own files (rule D9). Then commit the change on a branch and merge it like any other.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { hooksStatus, installHooks } from './lib/hooks.mjs';

const USAGE = `usage: node update-hooks.mjs [<repo folder>]   (default: the current folder)
exit codes: 0 updated or already current, 1 failed, 2 bad usage`;

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  if (argv.length > 1 || argv.some((a) => a.startsWith('-'))) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  let root;
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: resolve(argv[0] ?? '.'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    process.stderr.write(`${resolve(argv[0] ?? '.')} isn't inside a git repo\n`);
    return 1;
  }
  const before = hooksStatus(root);
  if (before.state === 'current') {
    process.stdout.write(`.factory/hooks in ${root} is already current (${before.have}).\n`);
    return 0;
  }
  if (before.state === 'ahead') {
    process.stderr.write(
      `.factory/hooks in ${root} is ${before.have}, newer than this plugin's ${before.want}. Update the plugin first: claude plugin update factory@factory\n`,
    );
    return 1;
  }
  const version = installHooks(root);
  const was = before.state === 'none' ? 'not installed' : (before.have ?? 'unknown');
  process.stdout.write(
    [
      `Guard hooks in ${root}: ${was} → ${version}`,
      '',
      'Now commit them on a branch and merge it into develop like any other change:',
      `  git switch -c chore/factory-hooks-${version}`,
      '  git add .factory/hooks',
      `  git commit -m "chore: factory guard hooks ${version}"`,
      '  git push -u origin HEAD',
      '  gh pr create --base develop --fill',
      '',
    ].join('\n'),
  );
  return 0;
}

process.exitCode = main(process.argv.slice(2));

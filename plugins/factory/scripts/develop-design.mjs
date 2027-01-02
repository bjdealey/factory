#!/usr/bin/env node
// @ts-check
// Copies the drawn screens to a folder, in a form that the agents' Read tool takes (lib/develop-design.mjs).
import { spawnSync } from 'node:child_process';
import { designHere, developDesign } from './lib/develop-design.mjs';

const DEVELOP = 'refs/remotes/origin/develop';
const USAGE = `usage: node develop-design.mjs [--here]
  Copies spec/design/ as origin/develop has it to a folder that git ignores. The pages are for reading: what is in
  their data: addresses, such as a font, is left out, and long lines are broken.
  --here   copy the spec/design/ of this folder instead, also before it has its pictures
  Prints JSON: {folder, screens: [{id, states: [{state, files}]}]}. The files are at their paths in that folder.
exit codes: 0 done, 1 there is no design, or it can't be read, 2 bad usage`;

function main() {
  const [option, ...more] = process.argv.slice(2);
  const here = option === '--here';
  if (more.length || (option !== undefined && !here)) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  if (!here) fetchDevelop();
  try {
    const design = here ? designHere() : developDesign(DEVELOP);
    if (!design)
      throw new Error(here ? 'there is no spec/design/ here' : 'develop has no spec/design/');
    process.stdout.write(`${JSON.stringify(design, null, 2)}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`develop-design: ${/** @type {Error} */ (err).message}\n`);
    return 1;
  }
}

function fetchDevelop() {
  // By its full name: a cloud session's clone follows only the branch that it started on.
  const branch = `+refs/heads/develop:${DEVELOP}`;
  const fetched = spawnSync('git', ['fetch', '--quiet', 'origin', branch], { timeout: 120_000 });
  if (fetched.status !== 0)
    process.stderr.write(
      "develop-design: couldn't fetch develop, so this is what was fetched last\n",
    );
}

process.exitCode = main();

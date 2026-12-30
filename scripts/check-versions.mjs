#!/usr/bin/env node
// @ts-check
// Fails when a branch changes the plugin, or the guard that products copy, without raising its
// version: /plugin update and doctor go by the version alone, so nobody would get the change.
// Usage: node scripts/check-versions.mjs <base ref>, in a clone with the base's history.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { compareVersions } from '../plugins/factory/scripts/lib/hooks.mjs';

const PLUGIN = 'plugins/factory';
const PARTS = [
  {
    name: 'the plugin',
    folder: PLUGIN,
    file: `${PLUGIN}/.claude-plugin/plugin.json`,
    read: (/** @type {string} */ text) => String(JSON.parse(text).version),
    also: ' (and package.json)',
  },
  {
    name: 'the guard',
    folder: `${PLUGIN}/guard`,
    file: `${PLUGIN}/guard/VERSION`,
    read: (/** @type {string} */ text) => text.trim(),
    also: '',
  },
];

/** @param {string[]} args */
function git(args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

const base = process.argv[2];
if (!base) {
  process.stderr.write('usage: node scripts/check-versions.mjs <base ref>\n');
  process.exit(2);
}
const from = git(['merge-base', base, 'HEAD']);
for (const { name, folder, file, read, also } of PARTS) {
  if (!git(['diff', '--name-only', from, 'HEAD', '--', folder])) {
    console.log(`${name}: unchanged`);
    continue;
  }
  const was = read(git(['show', `${base}:${file}`]));
  const now = read(readFileSync(file, 'utf8'));
  if (compareVersions(now, was) > 0) {
    console.log(`${name}: ${was} -> ${now}`);
  } else {
    console.log(
      `::error file=${file}::${folder} changed, but its version is ${now} and the base has ${was}. Raise it${also}, or existing installs won't get the change.`,
    );
    process.exitCode = 1;
  }
}

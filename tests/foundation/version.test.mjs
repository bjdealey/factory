// @ts-check
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/** @param {string} path */
const versionOf = (path) =>
  JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')).version;

test('plugin.json and package.json carry the same version', () => {
  const plugin = versionOf('plugins/factory/.claude-plugin/plugin.json');
  assert.match(plugin, /^\d+\.\d+\.\d+$/);
  assert.equal(versionOf('package.json'), plugin);
});

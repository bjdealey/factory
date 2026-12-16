// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)));

/** @param {string} relativePath */
function readJson(relativePath) {
  return JSON.parse(readFileSync(join(repoRoot, relativePath), 'utf8'));
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

test('marketplace lists the factory plugin from a subfolder that exists', () => {
  const marketplace = readJson('.claude-plugin/marketplace.json');
  assert.equal(marketplace.name, 'factory');
  const entry = marketplace.plugins.find(
    (/** @type {{ name: string }} */ p) => p.name === 'factory',
  );
  assert.ok(entry, 'marketplace.json has no "factory" plugin entry');
  assert.match(entry.source, /^\.\//, 'a plugin source inside the repo must start with ./');
  assert.ok(!entry.source.includes('..'), 'a plugin source must not climb out of the repo');
  const pluginDir = join(repoRoot, entry.source);
  assert.ok(
    existsSync(pluginDir) && statSync(pluginDir).isDirectory(),
    `${entry.source} is missing`,
  );
});

test('plugin.json matches the marketplace entry and has a semver version', () => {
  const plugin = readJson('plugins/factory/.claude-plugin/plugin.json');
  assert.equal(plugin.name, 'factory');
  assert.match(plugin.version, SEMVER);
  assert.equal(plugin.license, 'MIT');
  assert.ok(plugin.author?.name, 'plugin.json needs an author');
});

test('hooks.json parses and declares a hooks object', () => {
  const hooks = readJson('plugins/factory/hooks/hooks.json');
  assert.equal(typeof hooks.hooks, 'object');
  assert.ok(hooks.hooks !== null && !Array.isArray(hooks.hooks));
});

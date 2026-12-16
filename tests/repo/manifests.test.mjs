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

// ChatGPT (Work mode, the desktop app's Plugins Directory, Codex) reads
// .agents/plugins/marketplace.json before .claude-plugin/marketplace.json, and
// .codex-plugin/plugin.json before .claude-plugin/plugin.json. When a manifest lists `skills`,
// ChatGPT scans only those paths, not the default ./skills/, so both folders must be listed.
test('ChatGPT marketplace points at the same plugin folder as the Claude one', () => {
  const chatgpt = readJson('.agents/plugins/marketplace.json');
  const claude = readJson('.claude-plugin/marketplace.json');
  assert.equal(chatgpt.name, claude.name);
  const entry = chatgpt.plugins.find((/** @type {{ name: string }} */ p) => p.name === 'factory');
  assert.ok(entry, '.agents/plugins/marketplace.json has no "factory" plugin entry');
  const claudeEntry = claude.plugins.find(
    (/** @type {{ name: string }} */ p) => p.name === 'factory',
  );
  assert.deepEqual(entry.source, { source: 'local', path: claudeEntry.source });
});

test('ChatGPT plugin manifest matches plugin.json and lists both skill folders', () => {
  const codex = readJson('plugins/factory/.codex-plugin/plugin.json');
  const claude = readJson('plugins/factory/.claude-plugin/plugin.json');
  for (const field of ['name', 'version', 'description', 'license', 'keywords']) {
    assert.deepEqual(codex[field], claude[field], `.codex-plugin/plugin.json ${field} differs`);
  }
  assert.deepEqual(codex.skills, ['./skills/', './skills/vendor/']);
  for (const path of codex.skills) {
    assert.ok(statSync(join(repoRoot, 'plugins/factory', path)).isDirectory(), `${path} missing`);
  }
});

test('hooks.json parses and declares a hooks object', () => {
  const hooks = readJson('plugins/factory/hooks/hooks.json');
  assert.equal(typeof hooks.hooks, 'object');
  assert.ok(hooks.hooks !== null && !Array.isArray(hooks.hooks));
});

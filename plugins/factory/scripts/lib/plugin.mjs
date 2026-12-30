// @ts-check
// Facts about the installed factory plugin itself, read from its own folder.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The plugin's root folder (the one holding `.claude-plugin/plugin.json`). */
export const PLUGIN_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/**
 * @param {string} [root]
 * @returns {string}
 */
export function pluginVersion(root = PLUGIN_ROOT) {
  return JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version;
}

/**
 * The factory's own repo (owner/name), for the product's plugin marketplace setting.
 */
export function factoryRepo() {
  const manifest = JSON.parse(
    readFileSync(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'),
  );
  const url = new URL(String(manifest.repository));
  return url.pathname.replace(/^\/|\.git$|\/$/g, '');
}

/**
 * Where the plugin's own skill `name` lives, or null if this version doesn't have it yet.
 * @param {string} name
 * @param {string} [root]
 * @returns {{ path: string, vendored: boolean } | null}
 */
export function findPluginSkill(name, root = PLUGIN_ROOT) {
  const own = join(root, 'skills', name, 'SKILL.md');
  if (existsSync(own)) return { path: own, vendored: false };
  const vendored = join(root, 'skills', 'vendor', name, 'SKILL.md');
  if (existsSync(vendored)) return { path: vendored, vendored: true };
  return null;
}

/** How to run gh in a text for the owner or an agent: it works in a cloud session too. */
export const GH = `node "${join(PLUGIN_ROOT, 'scripts', 'gh.mjs')}"`;

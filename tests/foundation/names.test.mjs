// @ts-check
// A plugin workflow runs as /factory:<meta.name>, the same namespace as the skills. When a
// workflow and a skill share a name, Claude Code loads the workflow's launcher for both the slash
// command and the Skill tool, so the skill never runs (0.9.1 shipped /factory:build and
// /factory:verify that way). Keep the two sets of names apart.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

const PLUGIN = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));

/** Every skill the plugin exposes, by the `name` in its SKILL.md (vendored ones included). */
function skillNames() {
  return readdirSync(join(PLUGIN, 'skills'), { recursive: true, encoding: 'utf8' })
    .filter((path) => /(^|[\\/])SKILL\.md$/.test(path))
    .map((path) => {
      const text = readFileSync(join(PLUGIN, 'skills', path), 'utf8');
      const name = /^---\r?\n[\s\S]*?^name:\s*['"]?([\w-]+)/m.exec(text)?.[1];
      assert.ok(name, `${path} has a name`);
      return name;
    });
}

/** Every workflow script's `meta.name`. */
function workflowNames() {
  return readdirSync(join(PLUGIN, 'workflows'))
    .filter((file) => file.endsWith('.js'))
    .map((file) => {
      const text = readFileSync(join(PLUGIN, 'workflows', file), 'utf8');
      const name = /^export const meta = \{\s*name: '([\w-]+)'/.exec(text)?.[1];
      assert.ok(name, `workflows/${file} starts with a meta block that has a name`);
      return name;
    });
}

describe('command names', () => {
  test('finds the skills and workflows', () => {
    assert.ok(skillNames().includes('build'));
    assert.ok(skillNames().includes('verify'));
    assert.deepEqual(workflowNames().sort(), ['build-workflow', 'verify-workflow']);
  });

  test('no workflow shares a name with a skill', () => {
    const skills = new Set(skillNames());
    for (const name of workflowNames()) {
      assert.ok(!skills.has(name), `workflow ${name} would hide the factory:${name} skill`);
    }
  });
});

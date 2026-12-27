// @ts-check
// T18: guard/ is copied into product repos as .factory/hooks/, so it must stand alone, and the
// settings template must register it the way SPEC-guardrails says.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { BUDGET_MS } from '../../plugins/factory/guard/lib/gh-lookup.mjs';

const PLUGIN = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
const GUARD_DIR = join(PLUGIN, 'guard');
const TEMPLATE = join(PLUGIN, 'templates', 'common', '.claude', 'settings.json');

/** @param {string} dir @returns {string[]} */
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe('guard/ stands alone', () => {
  it('imports only Node built-ins and files inside guard/', () => {
    for (const file of files(GUARD_DIR).filter((f) => f.endsWith('.mjs'))) {
      const source = readFileSync(file, 'utf8');
      for (const [, spec] of source.matchAll(/(?:^|\n)\s*import\s[^'"]*['"]([^'"]+)['"]/g)) {
        if (spec.startsWith('node:')) continue;
        assert.ok(
          spec.startsWith('./') || spec.startsWith('../'),
          `${relative(PLUGIN, file)}: ${spec}`,
        );
        const target = resolve(dirname(file), spec);
        assert.ok(
          target.startsWith(GUARD_DIR + sep),
          `${relative(PLUGIN, file)} reaches outside guard/: ${spec}`,
        );
      }
      // JSDoc type imports (`import('./x.mjs').T`) are fine; code must not load modules at run time.
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(code, /\bimport\s*\(/, `${relative(PLUGIN, file)} uses a dynamic import`);
    }
  });

  it('has a semver VERSION file', () => {
    assert.match(readFileSync(join(GUARD_DIR, 'VERSION'), 'utf8'), /^\d+\.\d+\.\d+\n$/);
  });

  it('works from a product repo as .factory/hooks/', () => {
    const root = mkdtempSync(join(tmpdir(), 'factory-hooks-'));
    try {
      const repo = join(root, 'product');
      mkdirSync(join(repo, '.git'), { recursive: true });
      writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/3-x\n');
      cpSync(GUARD_DIR, join(repo, '.factory', 'hooks'), { recursive: true });
      /** @param {string} command */
      const run = (command) =>
        spawnSync(process.execPath, [join(repo, '.factory', 'hooks', 'guard.mjs')], {
          cwd: repo,
          input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command } }),
          encoding: 'utf8',
          env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
        });
      const blocked = run('git push origin main');
      assert.equal(blocked.status, 2, blocked.stderr);
      assert.match(blocked.stderr, /^blocked: D2: /);
      const allowed = run('git push -u origin feat/3-x');
      assert.equal(allowed.status, 0, allowed.stderr);
      const edit = spawnSync(process.execPath, [join(repo, '.factory', 'hooks', 'guard.mjs')], {
        cwd: repo,
        input: JSON.stringify({
          cwd: repo,
          tool_name: 'Edit',
          tool_input: { file_path: join(repo, '.factory', 'hooks', 'guard.mjs') },
        }),
        encoding: 'utf8',
      });
      assert.equal(edit.status, 2, 'Claude cannot edit its own hooks');
      assert.match(edit.stderr, /^blocked: D9: /);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('settings template', () => {
  const settings = JSON.parse(readFileSync(TEMPLATE, 'utf8'));

  it('registers the guard as a PreToolUse project hook for every tool it judges', () => {
    const [entry] = settings.hooks.PreToolUse;
    assert.equal(settings.hooks.PreToolUse.length, 1);
    assert.equal(entry.hooks[0].command, 'node "${CLAUDE_PROJECT_DIR}/.factory/hooks/guard.mjs"');
    const matcher = new RegExp(`^(?:${entry.matcher})$`);
    for (const tool of [
      'Bash',
      'PowerShell',
      'Read',
      'Edit',
      'Write',
      'MultiEdit',
      'NotebookEdit',
      'Grep',
    ]) {
      assert.ok(matcher.test(tool), tool);
    }
    assert.ok(matcher.test('mcp__github__merge_pull_request'));
    assert.ok(matcher.test('mcp__railway__deploy'));
    // A hook that times out allows the call, so the lookups must give up well before it does.
    assert.ok(BUDGET_MS <= (entry.hooks[0].timeout - 5) * 1000, `${BUDGET_MS} ms of lookups`);
    assert.ok(BUDGET_MS >= 5000, 'room for a slow gh lookup');
  });

  it('runs the quality gate on Stop and SubagentStop, with room for the 6-minute check', () => {
    for (const event of ['Stop', 'SubagentStop']) {
      const hook = settings.hooks[event][0].hooks[0];
      assert.equal(hook.command, 'node "${CLAUDE_PROJECT_DIR}/.factory/hooks/quality-gate.mjs"');
      assert.ok(hook.timeout > 360, `${event} timeout ${hook.timeout}`);
    }
  });

  it('has exactly the backstop deny list from SPEC-guardrails', () => {
    assert.deepEqual(settings.permissions.deny, [
      'Bash(gh secret set:*)',
      'Bash(gh secret delete:*)',
      'Bash(gh repo delete:*)',
      'Bash(eas submit:*)',
      'Bash(npm publish:*)',
      'Bash(pnpm publish:*)',
      'Read(./.env)',
      'Read(./.env.*)',
      'Read(**/*.pem)',
      'Read(**/*.p12)',
      'Read(**/*.pfx)',
      'Read(**/*.p8)',
    ]);
    assert.equal(settings.permissions.allow, undefined, 'the template allows nothing extra');
  });

  it('enables the plugins and leaves the plugin repo as a placeholder', () => {
    assert.equal(settings.enabledPlugins['factory@factory'], true);
    assert.equal(settings.enabledPlugins['agent-skills@addy-agent-skills'], true);
    assert.equal(settings.extraKnownMarketplaces.factory.source.repo, '{{factoryRepo}}');
    assert.doesNotMatch(
      JSON.stringify(settings),
      /[A-Za-z]:\\|\/Users\/|\/home\//,
      'no machine paths',
    );
  });
});

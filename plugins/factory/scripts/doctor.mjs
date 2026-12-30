#!/usr/bin/env node
// @ts-check
// /factory:doctor (SPEC-foundation): can this machine run the factory? Checks Node, gh sign-in
// and the plugin version, and finds every skill pipeline.md names. Read-only.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { operateStatus } from './add-operate.mjs';
import { checkSkills, claudeConfigDir, parsePipelineSkills } from './lib/doctor-core.mjs';
import { ghSucceeds } from './lib/gh.mjs';
import { usesRest } from './lib/gh-rest.mjs';
import { hooksStatus } from './lib/hooks.mjs';
import { PLUGIN_ROOT, pluginVersion } from './lib/plugin.mjs';

const USAGE = `usage: node doctor.mjs [--json]
exit codes: 0 everything needed is there, 1 something is missing or failed, 2 bad usage`;
const MIN_NODE = 22;

/** @param {string} dir */
const hasOrigin = (dir) =>
  spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, stdio: 'ignore' }).status === 0;

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { json: { type: 'boolean' } } }));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n${USAGE}\n`);
    return 2;
  }
  const env = process.env;
  const projectDir = env.CLAUDE_PROJECT_DIR || process.cwd();
  const version = pluginVersion();

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  // In a cloud session this reads GitHub, as `gh auth status` calls a token that works invalid.
  const cloud = usesRest(env);
  const gh = ghSucceeds(['auth', 'status', '--hostname', 'github.com'], { cwd: projectDir, env });
  // A session reaches only the repos it was given, so this folder's own is read as well.
  const inRepo = cloud && gh.ok && hasOrigin(projectDir);
  const repo = inRepo
    ? ghSucceeds(['repo', 'view', '--json', 'defaultBranchRef'], { cwd: projectDir, env })
    : gh;
  const checks = [
    {
      name: 'node',
      ok: nodeMajor >= MIN_NODE,
      detail: `Node ${process.versions.node}${nodeMajor >= MIN_NODE ? '' : `; the factory needs ${MIN_NODE} or later`}`,
    },
    {
      name: 'gh',
      ok: gh.ok && repo.ok,
      detail: cloud
        ? gh.ok
          ? repo.ok
            ? 'GitHub answers in this cloud session'
            : `this cloud session can't read this folder's GitHub repo (${repo.detail}). Start a session with that repo selected, or try again if GitHub is down`
          : `GitHub can't be read from this cloud session (${gh.detail}). Connect GitHub in your claude.ai account if it isn't, then start a new session`
        : gh.ok
          ? 'gh is signed in to github.com'
          : `gh isn't installed or isn't signed in (${gh.detail}). Run: gh auth login`,
    },
    { name: 'plugin', ok: true, detail: `factory plugin ${version}` },
  ];

  const pipeline = parsePipelineSkills(
    readFileSync(join(PLUGIN_ROOT, 'skills', '_shared', 'pipeline.md'), 'utf8'),
  );
  const { results, warnings, notes, fixes } = checkSkills(pipeline, {
    configDir: claudeConfigDir(env),
    projectDir,
    pluginRoot: PLUGIN_ROOT,
    cloud,
  });
  // A product repo's own copy of the guard (.factory/hooks): say if it's out of date.
  const hooks = hooksStatus(projectDir);
  const updateHooks = `run in your own terminal: node "${join(PLUGIN_ROOT, 'scripts', 'update-hooks.mjs')}" "${projectDir}"`;
  if (hooks.state === 'behind') {
    warnings.push(`this repo's guard hooks are ${hooks.have}; the plugin has ${hooks.want}`);
    fixes.push(updateHooks);
  } else if (hooks.state === 'changed') {
    warnings.push(`this repo's .factory/hooks differ from the plugin's guard ${hooks.want}`);
    fixes.push(updateHooks);
  } else if (hooks.state === 'ahead') {
    notes.push(
      `this repo's guard hooks (${hooks.have}) are newer than the plugin's (${hooks.want}): update the plugin`,
    );
  }
  if (hooks.state !== 'none') {
    checks.push({
      name: 'hooks',
      ok: true,
      detail: `guard hooks ${hooks.have} in this repo (${hooks.state})`,
    });
  }
  // Its Operate files (.factory/operate/TRIAGE.md, the triager and hotfixer, the Sentry poller),
  // rendered from this plugin's templates: say if a newer plugin has changed them.
  const operate = operateStatus(projectDir);
  if (operate?.behind.length) {
    warnings.push(
      `this repo's Operate files differ from the plugin's: ${operate.behind.join(', ')}`,
    );
    fixes.push(
      `run in your own terminal: node "${join(PLUGIN_ROOT, 'scripts', 'add-operate.mjs')}" --update --dir "${projectDir}", then open a PR into develop with what it changed`,
    );
  }
  const missing = results.filter((r) => r.status === 'missing' && r.needed === 'required');
  const healthy = checks.every((check) => check.ok) && missing.length === 0;

  if (values.json) {
    process.stdout.write(
      `${JSON.stringify({ healthy, plugin: version, checks, skills: results, warnings, notes, fixes }, null, 2)}\n`,
    );
    return healthy ? 0 : 1;
  }

  const lines = [`factory doctor, plugin ${version}`, '', 'Checks'];
  for (const check of checks) lines.push(`  ${check.ok ? 'ok     ' : 'FAILED '} ${check.detail}`);
  lines.push('', `Skills named in pipeline.md (${results.length})`);
  const width = Math.max(...results.map((r) => r.name.length));
  for (const r of results) {
    const label = { found: 'found  ', missing: 'MISSING', planned: 'planned' }[r.status];
    const detail = [r.source, r.note].filter(Boolean).join('; ');
    lines.push(`  ${label}  ${r.name.padEnd(width)}  ${detail}`);
  }
  if (warnings.length) lines.push('', 'Warnings', ...warnings.map((w) => `  - ${w}`));
  if (notes.length) lines.push('', 'Notes', ...notes.map((n) => `  - ${n}`));
  if (fixes.length) lines.push('', 'To fix', ...fixes.map((f) => `  - ${f}`));
  const found = results.filter((r) => r.status === 'found').length;
  const planned = results.filter((r) => r.status === 'planned').length;
  lines.push(
    '',
    `Result: ${healthy ? 'ready' : 'not ready'}. ${found} found, ${missing.length} missing, ${planned} planned for later tasks.`,
  );
  process.stdout.write(`${lines.join('\n')}\n`);
  return healthy ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));

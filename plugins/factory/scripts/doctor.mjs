#!/usr/bin/env node
// @ts-check
// /factory:doctor (SPEC-foundation): can this machine run the factory? Checks Node, gh sign-in
// and the plugin version, and finds every skill pipeline.md names. In a cloud session it also checks
// that the network lets it reach the product's staging, which Verify needs. Read-only.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { operateStatus } from './add-operate.mjs';
import { checkSkills, claudeConfigDir, parsePipelineSkills } from './lib/doctor-core.mjs';
import { ghJson, ghRun, ghSucceeds } from './lib/gh.mjs';
import { usesRest } from './lib/gh-rest.mjs';
import { compareVersions, hooksStatus } from './lib/hooks.mjs';
import { PLUGIN_ROOT, pluginVersion } from './lib/plugin.mjs';
import { PRODUCT_FILE, ProductError, readProduct } from './lib/product.mjs';
import { networkBlocks, stagingUrl } from './lib/staging-url.mjs';

const USAGE = `usage: node doctor.mjs [--json]
exit codes: 0 everything needed is there, 1 something is missing or failed, 2 bad usage`;
const MIN_NODE = 22;

/** @param {string} dir */
const hasOrigin = (dir) =>
  spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, stdio: 'ignore' }).status === 0;

/**
 * Whether this cloud session may reach the product's staging: the host it may not, or why that
 * isn't known.
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<{ blocked?: string, unknown?: string }>}
 */
async function stagingAccess(cwd, env) {
  try {
    const { nameWithOwner } = ghJson(['repo', 'view', '--json', 'nameWithOwner'], { cwd, env });
    const url = stagingUrl(nameWithOwner, env);
    return (await networkBlocks(url, env)) ? { blocked: new URL(url).host } : {};
  } catch (err) {
    return { unknown: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The version of the guard hooks on the repo's develop, or '' if GitHub can't say.
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 */
function hooksOnDevelop(cwd, env) {
  try {
    const { nameWithOwner } = ghJson(['repo', 'view', '--json', 'nameWithOwner'], { cwd, env });
    const path = `repos/${nameWithOwner}/contents/.factory/hooks/VERSION?ref=develop`;
    const { content } = JSON.parse(ghRun(['api', path], { cwd, env }));
    const version = Buffer.from(String(content), 'base64').toString('utf8').trim();
    return /^\d+(\.\d+)+$/.test(version) ? version : '';
  } catch {
    return '';
  }
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
async function main(argv) {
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
  // Nobody can type a shell command into a cloud session, so there Claude opens the PR when asked.
  const updateHooks = cloud
    ? 'tell Claude here: "open the PR that updates the guard hooks". Then merge that PR into develop yourself'
    : `run in your own terminal: node "${join(PLUGIN_ROOT, 'scripts', 'update-hooks.mjs')}" "${projectDir}"`;
  const merged =
    hooks.state === 'behind' && gh.ok && hasOrigin(projectDir)
      ? hooksOnDevelop(projectDir, env)
      : '';
  if (merged && hooks.want && compareVersions(merged, hooks.want) >= 0) {
    notes.push(
      `this checkout's guard hooks are ${hooks.have}. develop on GitHub has ${merged} already, which reaches main with your next release: there's nothing to do`,
    );
  } else if (hooks.state === 'behind') {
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
  // Its Operate files (.factory/operate/TRIAGE.md, the triager and hotfixer, and but for an extension the Sentry poller),
  // rendered from this plugin's templates: say if a newer plugin has changed them.
  let operate = null;
  let mobile = false;
  let extension = false;
  try {
    // An app has no staging: GitHub builds and runs it. Nor has an extension, which is built here.
    const product = readProduct(projectDir);
    mobile = Boolean(product?.mobile);
    extension = Boolean(product?.extension);
    operate = operateStatus(projectDir);
  } catch (err) {
    if (!(err instanceof ProductError)) throw err;
    warnings.push(`this product's settings can't be used. ${err.message}`);
    fixes.push(`put ${PRODUCT_FILE} right, or restore it from main`);
  }
  if (operate?.behind.length) {
    warnings.push(
      `this repo's Operate files differ from the plugin's: ${operate.behind.join(', ')}`,
    );
    fixes.push(
      cloud
        ? 'tell Claude here: "update the Operate files and open a PR into develop"'
        : `run in your own terminal: node "${join(PLUGIN_ROOT, 'scripts', 'add-operate.mjs')}" --update --dir "${projectDir}", then open a PR into develop with what it changed`,
    );
  }
  if (cloud && inRepo && repo.ok && hooks.state !== 'none' && !mobile && !extension) {
    const staging = await stagingAccess(projectDir, env);
    if (staging.blocked) {
      warnings.push(
        `this session's network doesn't allow staging (${staging.blocked}), so Verify would stop there`,
      );
      fixes.push(
        `in this cloud environment's settings, under Network access, allow ${staging.blocked}, or tell Claude here to ask you for it`,
      );
    } else if (staging.unknown) {
      notes.push(`staging wasn't checked: ${staging.unknown}`);
    } else {
      checks.push({ name: 'staging', ok: true, detail: "this session's network allows staging" });
    }
  }
  // `expo install` asks it which version of a package fits.
  const expo = 'api.expo.dev';
  if (cloud && mobile && (await networkBlocks(`https://${expo}`, env))) {
    warnings.push(
      `this session's network doesn't allow Expo (${expo}), so adding a package to the app takes longer: its version comes from a list that may be older`,
    );
    fixes.push(
      `in this cloud environment's settings, under Network access, allow ${expo}, or tell Claude here to ask you for it`,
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

process.exitCode = await main(process.argv.slice(2));

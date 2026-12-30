// @ts-check
// What /factory:doctor checks: can Claude Code find every skill pipeline.md names, under the
// name the factory calls it by? Reads files only (pipeline.md, Claude Code's plugin records
// and settings, skill folders); changes nothing.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { findPluginSkill } from './plugin.mjs';

/**
 * @typedef {{
 *   name: string, namespace: 'agent-skills' | 'factory', skill: string,
 *   stages: string, needed: 'required' | 'optional', builtIn: string | null
 * }} PipelineSkill
 */
/**
 * @typedef {{
 *   name: string, needed: 'required' | 'optional',
 *   status: 'found' | 'missing' | 'planned', source: string, note: string
 * }} SkillResult
 */
/** @typedef {{ scope: string, installPath: string, version?: string, projectPath?: string }} PluginInstall */

export const AGENT_SKILLS_INSTALL =
  'In Claude Code: /plugin marketplace add addyosmani/agent-skills, then /plugin install agent-skills@addy-agent-skills';

/** What brings a missing plugin into a cloud session. @param {string} name */
const turnOn = (name) =>
  `Turn on the ${name} plugin in your claude.ai account's plugin settings, then start a new session`;

/**
 * The rows of the Skills table in pipeline.md.
 * @param {string} markdown
 * @returns {PipelineSkill[]}
 */
export function parsePipelineSkills(markdown) {
  const section = markdown.split(/^## Skills\s*$/m)[1];
  if (section === undefined) throw new Error('pipeline.md has no "## Skills" section');
  /** @type {PipelineSkill[]} */
  const rows = [];
  for (const line of section.split(/\r?\n/)) {
    const match =
      /^\|\s*`(agent-skills|factory):([a-z0-9-]+)`\s*\|([^|]*)\|([^|]*)\|([^|]*)\|\s*$/.exec(line);
    if (!match) continue;
    const [, namespace, skill, stages, needed, builtIn] = match;
    const neededValue = needed.trim();
    if (neededValue !== 'required' && neededValue !== 'optional') {
      throw new Error(`pipeline.md: "${neededValue}" isn't required or optional (${skill})`);
    }
    rows.push({
      name: `${namespace}:${skill}`,
      namespace: /** @type {'agent-skills' | 'factory'} */ (namespace),
      skill,
      stages: stages.trim(),
      needed: neededValue,
      builtIn: /^T\d+[a-z]?$/.test(builtIn.trim()) ? builtIn.trim() : null,
    });
  }
  if (rows.length === 0) throw new Error('pipeline.md: the Skills table has no rows');
  return rows;
}

/**
 * Claude Code's config folder (`CLAUDE_CONFIG_DIR`, else ~/.claude).
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function claudeConfigDir(env) {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

/**
 * @param {string} path
 * @returns {any}
 */
function readJsonOrNull(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * @param {string} a
 * @param {string} b
 */
function samePath(a, b) {
  const norm = (/** @type {string} */ p) => {
    const full = resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? full.toLowerCase() : full;
  };
  return norm(a) === norm(b);
}

/**
 * Whether `key` (plugin@marketplace) is enabled for `projectDir`: user settings, then project,
 * then local settings, the later winning.
 * @param {string} key
 * @param {string} configDir
 * @param {string} projectDir
 * @returns {boolean}
 */
export function isPluginEnabled(key, configDir, projectDir) {
  let enabled = false;
  for (const path of [
    join(configDir, 'settings.json'),
    join(projectDir, '.claude', 'settings.json'),
    join(projectDir, '.claude', 'settings.local.json'),
  ]) {
    const value = readJsonOrNull(path)?.enabledPlugins?.[key];
    if (typeof value === 'boolean') enabled = value;
  }
  return enabled;
}

/**
 * The install of plugin `name` (from any marketplace) that applies in `projectDir`: a user-scope
 * install, or a project or local install made for this folder.
 * @param {string} name
 * @param {string} configDir
 * @param {string} projectDir
 * @returns {{ key: string, install: PluginInstall } | null}
 */
export function findPluginInstall(name, configDir, projectDir) {
  const records = readJsonOrNull(join(configDir, 'plugins', 'installed_plugins.json'));
  const plugins = records && typeof records.plugins === 'object' ? records.plugins : {};
  for (const [key, installs] of Object.entries(plugins)) {
    if (!key.startsWith(`${name}@`) || !Array.isArray(installs)) continue;
    const install = installs.find(
      (/** @type {PluginInstall} */ entry) =>
        entry &&
        typeof entry.installPath === 'string' &&
        (entry.scope === 'user' ||
          (typeof entry.projectPath === 'string' && samePath(entry.projectPath, projectDir))),
    );
    if (install) return { key, install };
  }
  return null;
}

/**
 * A plugin that's turned on in the owner's claude.ai account. A cloud session gets those in
 * plugins/synced/<account>/<folder>/, where the folder may be an id: the name is in the plugin's
 * own plugin.json.
 * @param {string} name
 * @param {string} configDir
 * @returns {{ path: string, version: string }[]} newest first
 */
export function findAccountPlugins(name, configDir) {
  const folders = (/** @type {string} */ dir) => {
    try {
      return readdirSync(dir).map((entry) => join(dir, entry));
    } catch {
      return []; // No such folder, or a file.
    }
  };
  const found = [];
  for (const path of folders(join(configDir, 'plugins', 'synced')).flatMap(folders)) {
    const about = readJsonOrNull(join(path, '.claude-plugin', 'plugin.json'));
    if (about?.name === name) found.push({ path, version: String(about.version ?? '') });
  }
  return found.sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }));
}

/**
 * Whether plugin `name` is installed for the whole user account and enabled in user settings,
 * so it loads in every project rather than only where a project enables it.
 * @param {string} name
 * @param {string} configDir
 * @returns {boolean}
 */
export function isEnabledForUser(name, configDir) {
  const records = readJsonOrNull(join(configDir, 'plugins', 'installed_plugins.json'));
  const plugins = records && typeof records.plugins === 'object' ? records.plugins : {};
  const enabled = readJsonOrNull(join(configDir, 'settings.json'))?.enabledPlugins ?? {};
  return Object.entries(plugins).some(
    ([key, installs]) =>
      key.startsWith(`${name}@`) &&
      Array.isArray(installs) &&
      installs.some((/** @type {PluginInstall} */ entry) => entry?.scope === 'user') &&
      enabled[key] === true,
  );
}

/**
 * Bare-name copies of a skill (as `npx skills` installs them), which load as `<name>` alongside
 * any namespaced copy.
 * @param {string} skill
 * @param {string} configDir
 * @param {string} projectDir
 * @returns {string[]}
 */
export function bareCopies(skill, configDir, projectDir) {
  return [join(configDir, 'skills', skill), join(projectDir, '.claude', 'skills', skill)].filter(
    (dir) => existsSync(join(dir, 'SKILL.md')),
  );
}

/**
 * @param {string} path
 * @returns {string}
 */
export function tildify(path) {
  const home = homedir();
  return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

/**
 * Finds each pipeline skill under the name the factory calls it by.
 *
 * Bare-name copies of a namespaced skill load twice. For agent-skills that's worth fixing: the
 * plugin provides them wherever it's enabled. For the factory's vendored skills it usually
 * isn't: unless the factory plugin is enabled for the whole user account, the bare copy is the
 * only one outside factory projects, so doctor only notes it.
 * @param {PipelineSkill[]} skills
 *
 * With `cloud`, plugins turned on in the owner's claude.ai account count as well.
 * @param {{ configDir: string, projectDir: string, pluginRoot: string, cloud?: boolean }} where
 * @returns {{ results: SkillResult[], warnings: string[], notes: string[], fixes: string[] }}
 */
export function checkSkills(skills, { configDir, projectDir, pluginRoot, cloud = false }) {
  const agentSkills = findPluginInstall('agent-skills', configDir, projectDir);
  const agentSkillsEnabled =
    agentSkills !== null && isPluginEnabled(agentSkills.key, configDir, projectDir);
  /** Where agent-skills loads from here, and how to name each. */
  const sources = [];
  if (agentSkills && agentSkillsEnabled) {
    const { version, scope, installPath } = agentSkills.install;
    sources.push({
      path: installPath,
      name: `${agentSkills.key} ${version ?? ''}`.trim(),
      from: `${agentSkills.key}${version ? ` ${version}` : ''} (${scope} scope)`,
    });
  }
  for (const { path, version } of cloud ? findAccountPlugins('agent-skills', configDir) : []) {
    const name = `agent-skills ${version}`.trim();
    sources.push({ path, name, from: `${name} (claude.ai account)` });
  }
  const factoryInstall = findPluginInstall('factory', configDir, projectDir);
  const factoryOn =
    (factoryInstall !== null && isPluginEnabled(factoryInstall.key, configDir, projectDir)) ||
    (cloud && findAccountPlugins('factory', configDir).length > 0);
  // One from the account is on in every cloud session, whatever the project.
  const factoryEverywhere =
    isEnabledForUser('factory', configDir) ||
    (cloud && findAccountPlugins('factory', configDir).length > 0);
  /** @type {SkillResult[]} */
  const results = [];
  /** @type {string[]} */
  const duplicates = [];
  /** @type {string[]} */
  const vendoredDuplicates = [];
  /** @type {string[]} */
  const bareOnly = [];

  for (const entry of skills) {
    const bare = bareCopies(entry.skill, configDir, projectDir);
    /** @type {SkillResult} */
    const result = {
      name: entry.name,
      needed: entry.needed,
      status: 'missing',
      source: '',
      note: '',
    };
    if (entry.namespace === 'factory') {
      const found = findPluginSkill(entry.skill, pluginRoot);
      if (found) {
        result.status = 'found';
        result.source = found.vendored ? 'factory (vendored)' : 'factory';
      } else if (entry.builtIn) {
        result.status = 'planned';
        result.note = `arrives with ${entry.builtIn}`;
      }
    } else if (sources.length) {
      const has = sources.find(({ path }) =>
        existsSync(join(path, 'skills', entry.skill, 'SKILL.md')),
      );
      if (has) {
        result.status = 'found';
        result.source = has.from;
      } else {
        result.note = `not in ${sources[0].name}`;
      }
    } else if (!agentSkills) {
      result.note = bare.length ? 'plugin not installed; bare copy only' : 'plugin not installed';
      if (bare.length) bareOnly.push(entry.skill);
    } else {
      result.note = `${agentSkills.key} is installed but not enabled here`;
    }
    if (result.status === 'found' && bare.length) {
      if (entry.namespace === 'factory' && !factoryEverywhere) vendoredDuplicates.push(entry.skill);
      else duplicates.push(entry.skill);
    }
    results.push(result);
  }

  const warnings = [];
  if (bareOnly.length) {
    warnings.push(
      `${bareOnly.length} agent-skills skill(s) exist only as bare-name copies (from npx skills, in ` +
        `${tildify(join(configDir, 'skills'))} or .claude/skills). Those load as "<name>", but the ` +
        'factory calls "agent-skills:<name>", which needs the agent-skills plugin.',
    );
  }
  if (duplicates.length) {
    warnings.push(
      `${duplicates.length} skill(s) also load under their bare names (${duplicates.join(', ')}), ` +
        `from copies in ${tildify(join(configDir, 'skills'))} or .claude/skills. ` +
        'Remove those copies (installed with npx skills) so only the namespaced skills load.',
    );
  }
  for (const result of results) {
    if (result.status === 'missing' && result.needed === 'optional') {
      warnings.push(`${result.name} is optional and not available: ${result.note}`);
    }
  }
  const notes = [];
  if (vendoredDuplicates.length) {
    notes.push(
      `${vendoredDuplicates.join(' and ')} also have bare-name copies, so in factory projects ` +
        'both load. That is harmless. Keep the bare copies: the factory plugin is not enabled for ' +
        'your whole user account, so in other projects they are the only ones.',
    );
  }
  const fixes = [];
  if (results.some((r) => r.status === 'missing' && r.name.startsWith('agent-skills:'))) {
    fixes.push(
      cloud
        ? sources.some(({ from }) => from.endsWith('(claude.ai account)'))
          ? `Update the agent-skills plugin in your claude.ai account's plugin settings, then start a new session`
          : turnOn('agent-skills')
        : agentSkills && !agentSkillsEnabled
          ? `Enable ${agentSkills.key}: /plugin, then enable it for this project or for your user`
          : AGENT_SKILLS_INSTALL,
    );
  }
  if (cloud && !factoryOn) {
    warnings.push(
      "the factory plugin isn't turned on in this cloud session, so its commands may not load",
    );
    fixes.push(turnOn('factory'));
  }
  return { results, warnings, notes, fixes };
}

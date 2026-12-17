// @ts-check
// T11: /factory:doctor and pipeline.md. Every skill pipeline.md names is reported as found,
// missing or planned, with where it comes from.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { addOperate } from '../../plugins/factory/bin/add-operate.mjs';
import { checkSkills, parsePipelineSkills } from '../../plugins/factory/bin/lib/doctor-core.mjs';
import { PLUGIN_ROOT } from '../../plugins/factory/bin/lib/plugin.mjs';
import { templateValues } from '../../plugins/factory/bin/lib/templates.mjs';
import { COMMANDS } from '../../plugins/factory/bin/lib/summary.mjs';
import { makeFactoryDir, removeFactoryDirs } from './ledger-helpers.mjs';

after(removeFactoryDirs);

const DOCTOR = fileURLToPath(new URL('../../plugins/factory/bin/doctor.mjs', import.meta.url));
const GH_STUB = fileURLToPath(new URL('../fixtures/gh/stub.mjs', import.meta.url));
const PIPELINE_TEXT = readFileSync(join(PLUGIN_ROOT, 'skills', '_shared', 'pipeline.md'), 'utf8');
const PIPELINE = parsePipelineSkills(PIPELINE_TEXT);
const AGENT_SKILLS = PIPELINE.filter((s) => s.namespace === 'agent-skills').map((s) => s.skill);
/** factory:* names in pipeline.md that are GitHub labels, not skills. */
const LABELS = new Set(['factory:spec', 'factory:release']);

/**
 * A Claude Code config folder and a project folder, set up as described.
 * @param {{
 *   install?: { scope: string, projectPath?: string },
 *   enabled?: boolean,
 *   pluginSkills?: string[],
 *   bare?: string[],
 *   factoryForUser?: boolean
 * }} setup factoryForUser: the factory plugin is installed and enabled for the whole account
 */
function machine({ install, enabled, pluginSkills = AGENT_SKILLS, bare = [], factoryForUser }) {
  const root = makeFactoryDir();
  const configDir = join(root, 'claude');
  const projectDir = join(root, 'project');
  mkdirSync(join(configDir, 'plugins'), { recursive: true });
  mkdirSync(projectDir);
  /** @type {Record<string, object[]>} */
  const plugins = {};
  /** @type {Record<string, boolean>} */
  const enabledPlugins = {};
  if (install) {
    const installPath = join(
      configDir,
      'plugins',
      'cache',
      'addy-agent-skills',
      'agent-skills',
      '0.6.19',
    );
    for (const skill of pluginSkills) {
      mkdirSync(join(installPath, 'skills', skill), { recursive: true });
      writeFileSync(join(installPath, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\n---\n`);
    }
    plugins['agent-skills@addy-agent-skills'] = [{ ...install, installPath, version: '0.6.19' }];
  }
  if (factoryForUser) {
    plugins['factory@factory'] = [{ scope: 'user', installPath: PLUGIN_ROOT, version: '0.1.0' }];
    enabledPlugins['factory@factory'] = true;
  }
  if (enabled !== undefined) enabledPlugins['agent-skills@addy-agent-skills'] = enabled;
  if (Object.keys(plugins).length) {
    writeFileSync(
      join(configDir, 'plugins', 'installed_plugins.json'),
      JSON.stringify({ version: 2, plugins }),
    );
  }
  if (Object.keys(enabledPlugins).length) {
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins }));
  }
  for (const skill of bare) {
    mkdirSync(join(configDir, 'skills', skill), { recursive: true });
    writeFileSync(join(configDir, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\n---\n`);
  }
  return { configDir, projectDir, pluginRoot: PLUGIN_ROOT };
}

/** @param {ReturnType<typeof checkSkills>['results']} results */
function byStatus(results) {
  /** @type {Record<string, string[]>} */
  const groups = {};
  for (const r of results) (groups[r.status] ??= []).push(r.name);
  return groups;
}

describe('pipeline.md', () => {
  test('its Skills table lists every skill the stage sections name, once', () => {
    const names = PIPELINE.map((s) => s.name);
    assert.equal(new Set(names).size, names.length, 'no duplicate rows');
    const body = PIPELINE_TEXT.split(/^## Skills\s*$/m)[0];
    const mentioned = new Set(
      [...body.matchAll(/`((?:agent-skills|factory):[a-z0-9-]+)`/g)]
        .map((match) => match[1])
        .filter((name) => !LABELS.has(name)),
    );
    const commands = new Set(
      [...body.matchAll(/`\/factory:([a-z]+)`/g)].map((m) => `factory:${m[1]}`),
    );
    for (const name of mentioned)
      assert.ok(names.includes(name), `${name} is missing from the table`);
    for (const name of names) {
      assert.ok(mentioned.has(name) || commands.has(name), `${name} isn't used by any stage`);
    }
  });

  test("the factory's stage commands arrive with the tasks status and resume report", () => {
    for (const { skill, task } of Object.values(COMMANDS)) {
      const row = PIPELINE.find((s) => s.name === `factory:${skill}`);
      if (row) assert.equal(row.builtIn, task, skill);
    }
  });
});

describe('doctor: finding skills', () => {
  test('agent-skills installed and enabled: all found, with the plugin as the source', () => {
    const where = machine({ install: { scope: 'user' }, enabled: true });
    const { results, warnings, fixes } = checkSkills(PIPELINE, where);
    const groups = byStatus(results);
    assert.equal(
      groups.missing,
      undefined,
      JSON.stringify(results.filter((r) => r.status === 'missing')),
    );
    assert.equal(groups.planned, undefined, 'every pipeline skill exists now');
    assert.equal(results.find((r) => r.name === 'factory:setup')?.source, 'factory');
    const interview = results.find((r) => r.name === 'agent-skills:interview-me');
    assert.equal(interview?.source, 'agent-skills@addy-agent-skills 0.6.19 (user scope)');
    const vendored = results.find((r) => r.name === 'factory:webapp-testing');
    assert.equal(vendored?.source, 'factory (vendored)');
    assert.deepEqual(warnings, []);
    assert.deepEqual(fixes, []);
  });

  test('not installed: missing, with the install command, and bare copies explained', () => {
    const where = machine({ bare: ['interview-me', 'idea-refine'] });
    const { results, warnings, fixes } = checkSkills(PIPELINE, where);
    const interview = results.find((r) => r.name === 'agent-skills:interview-me');
    assert.equal(interview?.status, 'missing');
    assert.equal(interview?.note, 'plugin not installed; bare copy only');
    assert.match(warnings[0], /^2 agent-skills skill\(s\) exist only as bare-name copies/);
    assert.match(fixes[0], /\/plugin install agent-skills@addy-agent-skills/);
  });

  test('installed but not enabled here, or installed for another project: missing', () => {
    const disabled = checkSkills(PIPELINE, machine({ install: { scope: 'user' }, enabled: false }));
    assert.match(
      disabled.results.find((r) => r.name.startsWith('agent-skills:'))?.note ?? '',
      /not enabled/,
    );
    assert.match(disabled.fixes[0], /^Enable agent-skills@addy-agent-skills/);

    const elsewhere = machine({
      install: { scope: 'local', projectPath: 'C:/somewhere/else' },
      enabled: true,
    });
    const results = checkSkills(PIPELINE, elsewhere).results;
    assert.equal(
      results.find((r) => r.name === 'agent-skills:idea-refine')?.note,
      'plugin not installed',
    );
  });

  test('a skill the installed version lacks is missing; an optional one only warns', () => {
    const where = machine({
      install: { scope: 'user' },
      enabled: true,
      pluginSkills: AGENT_SKILLS.filter(
        (s) => s !== 'shipping-and-launch' && s !== 'browser-testing-with-devtools',
      ),
    });
    const { results, warnings } = checkSkills(PIPELINE, where);
    assert.deepEqual(byStatus(results).missing, [
      'agent-skills:browser-testing-with-devtools',
      'agent-skills:shipping-and-launch',
    ]);
    assert.equal(
      results.find((r) => r.name === 'agent-skills:shipping-and-launch')?.note,
      'not in agent-skills@addy-agent-skills 0.6.19',
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /browser-testing-with-devtools is optional/);
  });

  test('warns when bare copies duplicate agent-skills; only notes vendored ones', () => {
    const where = machine({
      install: { scope: 'user' },
      enabled: true,
      bare: ['webapp-testing', 'verification-before-completion', 'interview-me'],
    });
    const { warnings, notes } = checkSkills(PIPELINE, where);
    assert.deepEqual(warnings.length, 1);
    assert.match(warnings[0], /^1 skill\(s\) also load under their bare names \(interview-me\)/);
    assert.equal(notes.length, 1);
    assert.match(
      notes[0],
      /^verification-before-completion and webapp-testing also have bare-name copies.*Keep the bare copies/,
    );
  });

  test('with the factory plugin enabled for the whole account, vendored duplicates warn too', () => {
    const where = machine({
      install: { scope: 'user' },
      enabled: true,
      bare: ['webapp-testing', 'interview-me'],
      factoryForUser: true,
    });
    const { warnings, notes } = checkSkills(PIPELINE, where);
    assert.deepEqual(notes, []);
    assert.match(
      warnings[0],
      /^2 skill\(s\) also load under their bare names \(webapp-testing, interview-me\)/,
    );
  });
});

describe('doctor: the command', () => {
  /**
   * @param {ReturnType<typeof machine>} where
   * @param {string[]} args
   * @param {Record<string, string>} [env]
   */
  function doctor(where, args, env = {}) {
    const result = spawnSync(process.execPath, [DOCTOR, ...args], {
      cwd: where.projectDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: where.configDir,
        CLAUDE_PROJECT_DIR: where.projectDir,
        FACTORY_GH_BIN: GH_STUB,
        ...env,
      },
    });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  test('ready: exit 0, every pipeline skill listed with its status', () => {
    const where = machine({ install: { scope: 'user' }, enabled: true });
    const result = doctor(where, []);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    for (const skill of PIPELINE) assert.ok(result.stdout.includes(skill.name), skill.name);
    assert.match(result.stdout, /ok +gh is signed in to github\.com/);
    assert.match(result.stdout, /Result: ready\. 31 found, 0 missing, 0 planned/);
  });

  test("a product whose Operate files are behind the plugin's: a warning and the update command", () => {
    const where = machine({ install: { scope: 'user' }, enabled: true });
    const values = templateValues({ name: 'demo', owner: 'acme', factoryRepo: 'acme/factory' });
    mkdirSync(join(where.projectDir, '.factory'), { recursive: true });
    writeFileSync(
      join(where.projectDir, '.factory', 'product.json'),
      JSON.stringify({ ...values, platforms: ['web'] }),
    );
    addOperate(where.projectDir);
    assert.doesNotMatch(doctor(where, []).stdout, /Operate/);

    writeFileSync(join(where.projectDir, '.factory', 'operate', 'TRIAGE.md'), 'an older one\n');
    const result = doctor(where, []);
    assert.equal(result.code, 0, 'a warning, not a failure');
    assert.match(
      result.stdout,
      /Operate files differ from the plugin's: \.factory\/operate\/TRIAGE\.md/,
    );
    assert.match(result.stdout, /add-operate\.mjs" --update --dir /);
  });

  test('gh signed out or skills missing: exit 1, with the fixes, and no account details', () => {
    const where = machine({});
    const result = doctor(where, [], { FACTORY_GH_SIGNED_OUT: '1' });
    assert.equal(result.code, 1);
    assert.match(result.stdout, /FAILED +gh isn't installed or isn't signed in .*gh auth login/);
    assert.match(result.stdout, /MISSING +agent-skills:interview-me/);
    assert.doesNotMatch(result.stdout, /Logged in|keyring|account octo/);
    const json = JSON.parse(doctor(where, ['--json'], { FACTORY_GH_SIGNED_OUT: '1' }).stdout);
    assert.equal(json.healthy, false);
    assert.equal(json.skills.length, PIPELINE.length);
  });
});

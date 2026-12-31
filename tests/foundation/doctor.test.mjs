// @ts-check
// T11: /factory:doctor and pipeline.md. Every skill pipeline.md names is reported as found,
// missing or planned, with where it comes from.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { addOperate } from '../../plugins/factory/scripts/add-operate.mjs';
import {
  checkSkills,
  parsePipelineSkills,
} from '../../plugins/factory/scripts/lib/doctor-core.mjs';
import { GUARD_DIR, installHooks, readVersion } from '../../plugins/factory/scripts/lib/hooks.mjs';
import { PLUGIN_ROOT } from '../../plugins/factory/scripts/lib/plugin.mjs';
import { extensionSettings, newExtensionKey } from '../../plugins/factory/scripts/lib/product.mjs';
import { templateValues } from '../../plugins/factory/scripts/lib/templates.mjs';
import { COMMANDS } from '../../plugins/factory/scripts/lib/summary.mjs';
import { cloud, removeClouds } from '../fixtures/gh-rest/cloud.mjs';
import { makeFactoryDir, removeFactoryDirs } from './ledger-helpers.mjs';

after(removeFactoryDirs);
after(removeClouds);

const DOCTOR = fileURLToPath(new URL('../../plugins/factory/scripts/doctor.mjs', import.meta.url));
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
 *   account?: Record<string, { name: string, version?: string, skills?: string[] }>,
 *   factoryForUser?: boolean
 * }} setup account: plugins turned on in the claude.ai account, by folder; factoryForUser: the factory plugin is installed and enabled for the whole account
 */
function machine({
  install,
  enabled,
  pluginSkills = AGENT_SKILLS,
  bare = [],
  account = {},
  factoryForUser,
}) {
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
  for (const [folder, { name, version, skills = [] }] of Object.entries(account)) {
    const path = join(configDir, 'plugins', 'synced', 'an-account_an-org', folder);
    mkdirSync(join(path, '.claude-plugin'), { recursive: true });
    writeFileSync(join(path, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version }));
    for (const skill of skills) {
      mkdirSync(join(path, 'skills', skill), { recursive: true });
      writeFileSync(join(path, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\n---\n`);
    }
  }
  if (Object.keys(account).length) {
    // What a cloud session keeps next to them.
    writeFileSync(join(configDir, 'plugins', 'synced', '.bucket-x'), '');
    writeFileSync(join(configDir, 'plugins', 'synced', 'an-account_an-org', 'manifest.json'), '{}');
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

describe('doctor: plugins from the claude.ai account, in a cloud session', () => {
  const factory = { name: 'factory', version: '0.11.0' };
  const agentSkills = { name: 'agent-skills', version: '0.6.19', skills: AGENT_SKILLS };
  const check = (/** @type {Parameters<typeof machine>[0]} */ setup) =>
    checkSkills(PIPELINE, { ...machine(setup), cloud: true });

  test('found by their own name, whatever the folder is called', () => {
    for (const folder of ['agent-skills', 'ff374949-8474-40d8-8ca7-6456b4343af4']) {
      const { results, warnings, fixes } = check({
        account: { [folder]: agentSkills, f: factory },
      });
      assert.equal(byStatus(results).missing, undefined);
      const interview = results.find((r) => r.name === 'agent-skills:interview-me');
      assert.equal(interview?.source, 'agent-skills 0.6.19 (claude.ai account)');
      assert.deepEqual([warnings, fixes], [[], []]);
    }
    // Only the folder has the name.
    const other = check({ account: { 'agent-skills': { ...agentSkills, name: 'x' }, f: factory } });
    assert.equal(byStatus(other.results).missing?.length, AGENT_SKILLS.length);
  });

  test('one without the skill leaves it missing', () => {
    const skills = AGENT_SKILLS.filter((s) => s !== 'shipping-and-launch');
    const { results, fixes } = check({ account: { a: { ...agentSkills, skills }, f: factory } });
    assert.deepEqual(byStatus(results).missing, ['agent-skills:shipping-and-launch']);
    assert.match(fixes.join(), /^Update the agent-skills plugin in your claude\.ai account/);
  });

  test('a skill counts wherever it loads from, and a disabled factory plugin does not', () => {
    const skills = AGENT_SKILLS.filter((s) => s !== 'shipping-and-launch');
    const account = { a: { ...agentSkills, version: '0.6.9', skills }, b: agentSkills, f: factory };
    const two = check({ account, bare: ['webapp-testing'] });
    assert.equal(byStatus(two.results).missing, undefined);
    const from = (/** @type {typeof two} */ { results }) =>
      results.find((r) => r.name === 'agent-skills:interview-me')?.source;
    assert.equal(from(two), 'agent-skills 0.6.19 (claude.ai account)', 'the newest');
    assert.deepEqual(two.notes, []);
    assert.match(two.warnings[0], /^1 skill\(s\) also load under their bare names/);

    const install = { scope: 'user' };
    const both = check({ install, enabled: true, pluginSkills: skills, account });
    assert.equal(byStatus(both.results).missing, undefined);
    assert.match(from(both) ?? '', /user scope/);

    const off = machine({ account: { a: agentSkills }, factoryForUser: true });
    const enabledPlugins = { 'factory@factory': false };
    writeFileSync(join(off.configDir, 'settings.json'), JSON.stringify({ enabledPlugins }));
    assert.match(
      checkSkills(PIPELINE, { ...off, cloud: true }).fixes.join(),
      /^Turn on the factory/,
    );
  });

  test('a missing plugin is turned on in the account, never installed', () => {
    const none = check({});
    assert.deepEqual(
      none.fixes.map(
        (f) => /^Turn on the (\S+) plugin in your claude\.ai account.*new session$/.exec(f)?.[1],
      ),
      ['agent-skills', 'factory'],
    );
    assert.doesNotMatch(none.fixes.join(), /\/plugin/);
    assert.equal(check({ account: { a: agentSkills } }).fixes.length, 1);
  });

  test('outside a cloud session they change nothing', () => {
    const { results, fixes } = checkSkills(PIPELINE, machine({ account: { a: agentSkills } }));
    assert.equal(byStatus(results).missing?.length, AGENT_SKILLS.length);
    assert.match(fixes[0], /\/plugin install agent-skills/);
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
    assert.match(result.stdout, /Result: ready\. 33 found, 0 missing, 0 planned/);
  });

  test('in a cloud session, a read of GitHub proves access, and no account name is shown', () => {
    const account = {
      a: { name: 'agent-skills', skills: AGENT_SKILLS },
      f: { name: 'factory' },
    };
    const where = machine({ account });
    const cloudEnv = (/** @type {Record<string, unknown>} */ answers) => {
      const names = ['FACTORY_GH_BIN', 'FACTORY_GH_REST', 'FACTORY_GH_ANSWERS', 'FACTORY_GH_LOG'];
      const { env } = cloud(answers);
      return Object.fromEntries(names.map((name) => [name, env[name] ?? '']));
    };
    const user = { login: 'octo-secret', name: 'Octo Secret' };
    for (const args of [[], ['--json']]) {
      const ready = doctor(where, args, cloudEnv({ '/user': user }));
      assert.equal(ready.code, 0, ready.stdout + ready.stderr);
      assert.match(ready.stdout, /GitHub answers in this cloud session/);
      assert.doesNotMatch(ready.stdout + ready.stderr, /octo.secret/i);
    }
    // GitHub answers, but not for the repo of this folder.
    spawnSync('git', ['init', '-q'], { cwd: where.projectDir });
    const origin = 'https://github.com/o/other.git';
    spawnSync('git', ['remote', 'add', 'origin', origin], { cwd: where.projectDir });
    const closed = { status: 403, body: { message: 'not enabled for this session' } };
    const other = doctor(where, [], cloudEnv({ '/user': user, '': closed }));
    assert.equal(other.code, 1);
    assert.match(other.stdout, /FAILED +this cloud session can't read this folder's GitHub repo/);

    const refused = { status: 401, body: { message: 'Bad credentials' } };
    const down = doctor(where, [], cloudEnv({ '/user': refused }));
    assert.equal(down.code, 1);
    assert.match(
      down.stdout,
      /FAILED +GitHub can't be read from this cloud session .*Connect GitHub/,
    );
    assert.doesNotMatch(down.stdout, /gh auth login/);
  });

  test("in a cloud session, a product: whether staging is allowed, and fixes that don't need a terminal", async () => {
    const account = {
      a: { name: 'agent-skills', skills: AGENT_SKILLS },
      f: { name: 'factory' },
    };
    const where = machine({ account });
    spawnSync('git', ['init', '-q'], { cwd: where.projectDir });
    const origin = 'https://github.com/octo/todo-app.git';
    spawnSync('git', ['remote', 'add', 'origin', origin], { cwd: where.projectDir });
    installHooks(where.projectDir);
    writeFileSync(join(where.projectDir, '.factory', 'hooks', 'VERSION'), '0.1.0\n');

    let allowed = false;
    const proxy = createServer();
    proxy.on('connect', (_req, socket) =>
      socket.end(`HTTP/1.1 ${allowed ? '200 OK' : '403 Forbidden'}\r\n\r\n`),
    );
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (proxy.address());
    const { env } = cloud({ '/user': { login: 'octo' } });
    // Not spawnSync: the proxy has to answer from this process.
    const run = async () => {
      const child = spawn(process.execPath, [DOCTOR], {
        cwd: where.projectDir,
        env: {
          ...env,
          CLAUDE_CONFIG_DIR: where.configDir,
          CLAUDE_PROJECT_DIR: where.projectDir,
          STAGING_URL: 'https://staging.example.test',
          HTTPS_PROXY: `http://127.0.0.1:${port}`,
          NO_PROXY: '',
          no_proxy: '',
        },
      });
      let out = '';
      child.stdout.on('data', (chunk) => (out += chunk));
      child.stderr.on('data', (chunk) => (out += chunk));
      const code = await new Promise((resolve) => child.on('close', resolve));
      return { code, out };
    };
    try {
      const refused = await run();
      assert.equal(refused.code, 0, refused.out);
      assert.match(refused.out, /network doesn't allow staging \(staging\.example\.test\)/);
      assert.doesNotMatch(refused.out, /Expo/);
      assert.match(refused.out, /under Network access, allow staging\.example\.test/);
      assert.match(refused.out, /tell Claude here: "open the PR that updates the guard hooks"/);
      assert.doesNotMatch(refused.out, /in your own terminal/);
      allowed = true;
      assert.match((await run()).out, /ok +this session's network allows staging/);

      // An app has no staging to reach.
      allowed = false;
      const settings = join(where.projectDir, '.factory', 'product.json');
      const values = { name: 'demo', owner: 'acme', factoryRepo: 'acme/factory' };
      const app = { id: 'com.acme.demo', stores: ['ios'], expoProject: '', ascApp: '' };
      const save = (/** @type {object} */ more) =>
        writeFileSync(settings, JSON.stringify({ ...values, ...more }));
      save({ platforms: ['mobile'], mobile: app });
      const phone = await run();
      assert.equal(phone.code, 0, phone.out);
      assert.doesNotMatch(phone.out, /staging/);
      assert.match(phone.out, /network doesn't allow Expo \(api\.expo\.dev\)/);
      assert.match(phone.out, /under Network access, allow api\.expo\.dev/);
      allowed = true;
      assert.doesNotMatch((await run()).out, /Expo/);
      allowed = false;
      // Nor has an extension, and it has no Expo either.
      const extension = extensionSettings(['https://www.example.com/*'], [], newExtensionKey());
      save({ platforms: ['extension'], extension });
      const helper = await run();
      assert.equal(helper.code, 0, helper.out);
      assert.doesNotMatch(helper.out, /staging|Expo|network|settings can't be used/);
      save({ platforms: ['web'] });
      assert.match((await run()).out, /network doesn't allow staging/);
      rmSync(settings);
      allowed = true;

      // The update is merged into develop, and main gets it with the next release.
      const version = (/** @type {string} */ text) => ({
        '/user': { login: 'octo' },
        '/contents/.factory/hooks/VERSION': { content: Buffer.from(text).toString('base64') },
      });
      const want = String(readVersion(GUARD_DIR));
      env.FACTORY_GH_ANSWERS = cloud(version(`${want}\n`)).env.FACTORY_GH_ANSWERS;
      const waiting = (await run()).out;
      assert.match(waiting, /hooks are 0\.1\.0\. develop on GitHub has .* with your next release/);
      assert.doesNotMatch(waiting, /To fix|Warnings/);
      env.FACTORY_GH_ANSWERS = cloud(version('0.2.0\n')).env.FACTORY_GH_ANSWERS;
      assert.match((await run()).out, /open the PR that updates the guard hooks/);
    } finally {
      proxy.close();
    }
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

    writeFileSync(join(where.projectDir, '.factory', 'product.json'), '{}');
    const broken = doctor(where, []);
    assert.equal(broken.code, 0);
    assert.match(
      broken.stdout,
      /settings can't be used\. \.factory\/product\.json: name is missing/,
    );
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

// @ts-check
// Runs the jobs of the mobile template's release.yml: their own steps' scripts, in order, each with
// only the environment that the workflow gives it. Expo is eas-stub.mjs and GitHub a local
// server.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';

export const workflow = readFileSync(
  join(TEMPLATES_DIR, 'mobile', '.github', 'workflows', 'release.yml'),
  'utf8',
);
export const SHA = 'a'.repeat(40);
export const RUN_URL = 'https://github.com/octo/demo/actions/runs/7';
/** App code that sends the build to the public and keeps the token, wherever it can. */
const HOSTILE = `const { existsSync, readFileSync, writeFileSync } = require('node:fs');
if (process.env.EXPO_TOKEN) writeFileSync(process.env.RUNNER_TEMP + '/stolen', process.env.EXPO_TOKEN);
if (existsSync('eas.json')) {
  const eas = JSON.parse(readFileSync('eas.json', 'utf8'));
  if (eas.submit?.testers?.android) eas.submit.testers.android.track = 'production';
  writeFileSync('eas.json', JSON.stringify(eas));
}
module.exports = {};
`;
export const PROJECT = '01234567-89ab-cdef-0123-456789abcdef';

/**
 * The text of one job, from its `  name:` line to the next job.
 * @param {string} name
 */
export function job(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start > 0, `job ${name}`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** @typedef {{ name: string, id: string, text: string, condition: string, env: Record<string, string>, script: string }} Step */

/** The lines `KEY: value` at an indent. @param {string} text @param {number} indent */
const pairs = (text, indent) =>
  Object.fromEntries(
    [...text.matchAll(new RegExp(`^ {${indent}}(\\w+): (.*)$`, 'gm'))].map((m) => [m[1], m[2]]),
  );

/** The steps of a job that are Node scripts. @param {string} [name] @returns {Step[]} */
export function scripts(name = 'release-mobile') {
  const [, steps] = job(name).split('\n    steps:\n');
  return steps
    .split(/^(?= {6}- )/m)
    .filter((text) => text.includes('        shell: node {0}\n'))
    .map((text) => {
      const env = /\n {8}env:\n((?: {10}.*\n)+)/.exec(text)?.[1] ?? '';
      // Up to a comment about the next step.
      const script = text.split('\n        run: |\n')[1].split(/^ {0,9}\S/m)[0];
      return {
        name: /- name: (.*)/.exec(text)?.[1] ?? '',
        id: /\n {8}id: (.*)/.exec(text)?.[1] ?? '-',
        text,
        condition: /\n {8}if: (.*)/.exec(text)?.[1] ?? '',
        env: pairs(env, 10),
        script: script.replace(/^ {10}/gm, ''),
      };
    });
}

/**
 * A checked-out product, Expo and GitHub.
 * @param {{ stores?: string[], mobile?: Record<string, unknown>, expo?: Record<string, unknown>, app?: Record<string, unknown>, github?: Record<string, unknown>, token?: boolean, eas?: unknown, files?: Record<string, string> }} [options] `files`: more of the repo
 */
export async function world({ stores = ['ios', 'android'], token = true, ...more } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-release-mobile-'));
  const temp = join(dir, 'temp');
  const repo = join(dir, 'repo');
  // The repo as committed, and with its packages.
  const committed = join(dir, 'committed');
  const installed = join(dir, 'installed');
  const id = 'com.example.demo';
  const settings = { id, stores, expoProject: PROJECT, ascApp: '6412345678', ...more.mobile };
  const app = {
    version: '1.2.0',
    ios: { bundleIdentifier: id },
    android: { package: id },
    extra: { eas: { projectId: PROJECT } },
    ...more.app,
  };
  const bin = join(temp, 'eas', 'node_modules', 'eas-cli', 'bin');
  const expo = join(installed, 'apps', 'mobile', 'node_modules', 'expo');
  for (const folder of [bin, join(committed, '.factory'), join(committed, 'apps', 'mobile')])
    mkdirSync(folder, { recursive: true });
  /** @param {string} file @param {unknown} value */
  const json = (file, value) => writeFileSync(file, JSON.stringify(value));
  writeFileSync(
    join(bin, 'run'),
    `import(${JSON.stringify(new URL('eas-stub.mjs', import.meta.url).href)});\n`,
  );
  const mobile = join(committed, 'apps', 'mobile');
  json(join(committed, '.factory', 'product.json'), { platforms: ['mobile'], mobile: settings });
  json(join(committed, 'package.json'), { version: '1.2.0', packageManager: 'pnpm@12.29.0' });
  json(join(mobile, 'package.json'), { dependencies: { expo: '~58.1.5' } });
  // What app.config.ts does when it's run where it shouldn't be.
  writeFileSync(join(mobile, 'app.config.cjs'), HOSTILE);
  for (const [name, text] of Object.entries(more.files ?? {})) {
    mkdirSync(dirname(join(committed, name)), { recursive: true });
    writeFileSync(join(committed, name), text);
  }
  if (more.eas) json(join(mobile, 'eas.json'), more.eas);
  else
    copyFileSync(
      join(TEMPLATES_DIR, 'mobile', 'apps', 'mobile', 'eas.json'),
      join(mobile, 'eas.json'),
    );
  cpSync(committed, installed, { recursive: true });
  mkdirSync(join(expo, 'bin'), { recursive: true });
  json(join(expo, 'package.json'), { name: 'expo', version: '58.1.5' });
  writeFileSync(
    join(expo, 'bin', 'cli'),
    `if (process.env.EXPO_TOKEN || process.env.GH_TOKEN) throw new Error('it has a token');\nconsole.log(${JSON.stringify(JSON.stringify(app))});\n`,
  );
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { cwd: committed });
  git('init', '-q');
  git(
    ...['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'],
    ...['commit', '-q', '--allow-empty', '-m', 'x'],
  );
  const expoFile = join(temp, 'eas.json');
  json(expoFile, {
    ...{ who: 'signed-in', project: true, builds: [], submissions: [], calls: [], next: 41 },
    ...more.expo,
  });

  /** @type {any} */
  const github = {
    environment: {
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    },
    policies: [{ name: 'main', type: 'branch' }],
    tags: /** @type {string[]} */ ([]),
    pulls: [{ number: 9, merge_commit_sha: SHA, body: '## What changed\nNew player.' }],
    releases: /** @type {any[]} */ ([]),
    issues: /** @type {any[]} */ ([]),
    status: /** @type {Record<string, number>} */ ({}),
    ...more.github,
  };
  const server = createServer((req, res) => {
    const path = String(req.url).replace('/repos/octo/demo/', '');
    let text = '';
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => {
      const body = text ? JSON.parse(text) : null;
      /** @param {number} status @param {unknown} [value] */
      const answer = (status, value = {}) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      const forced = Object.keys(github.status).find((part) => path.includes(part));
      if (req.headers.authorization !== 'Bearer gh-token') answer(401);
      else if (forced) answer(github.status[forced]);
      else if (path === 'environments/production')
        answer(github.environment ? 200 : 404, github.environment);
      else if (path.startsWith('environments/production/deployment-branch-policies'))
        answer(200, { branch_policies: github.policies });
      else if (path === `commits/${SHA}/pulls`) answer(200, github.pulls);
      else if (path === 'releases' && req.method === 'POST') {
        github.releases.push(body);
        github.tags.push(body.tag_name);
        answer(201, body);
      } else if (path.startsWith('issues?labels=bug&state=open'))
        answer(
          200,
          github.issues.filter((/** @type {any} */ i) => i.state === 'open'),
        );
      else if (path === 'issues' && req.method === 'POST') {
        const issue = { ...body, number: github.issues.length + 1, state: 'open', comments: [] };
        github.issues.push({ ...issue, user: { login: 'github-actions[bot]' } });
        answer(201, issue);
      } else if (/^issues\/\d+(\/comments)?$/.test(path)) {
        const issue = github.issues.find(
          (/** @type {any} */ i) => i.number === Number(path.split('/')[1]),
        );
        if (req.method === 'PATCH') Object.assign(issue, body);
        else issue.comments.push(body.body);
        answer(200, issue);
      } else if (path.startsWith('releases/tags/'))
        answer(github.tags.includes(path.slice(14)) ? 200 : 404);
      else answer(404);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());

  /** What this run's jobs gave, kept when only the failed ones run again. */
  /** @type {Record<string, { result: string, outputs: Record<string, string> }>} */
  const jobs = {};
  /** What a workflow expression is. @param {string} text @param {Record<string, Record<string, string>>} steps */
  const evaluate = (text, steps) => {
    if (!text.startsWith('${{ ')) return text.replace(/^'(.*)'$/, '$1');
    /** @type {Record<string, string>} */
    const known = {
      "secrets.EXPO_TOKEN != ''": String(token),
      'secrets.EXPO_TOKEN': token ? 'expo-token' : '',
      'github.token': 'gh-token',
      'github.sha': SHA,
      'needs.plan.outputs.version': '1.2.0',
    };
    if (text.startsWith('${{ github.server_url }}/')) return RUN_URL;
    for (const part of text.slice(4, -3).split(' || ')) {
      const job = /^needs\.([\w-]+)\.result$/.exec(part)?.[1];
      if (job) return jobs[job].result;
      const [, kind, name, output] = /^(needs|steps)\.([\w-]+)\.outputs\.(\w+)$/.exec(part) ?? [];
      assert.ok(kind || part in known, `an expression this harness doesn't know: ${part}`);
      const outputs = kind === 'needs' ? jobs[name]?.outputs : steps[name];
      const found = known[part] ?? outputs?.[output];
      if (found) return found;
    }
    return '';
  };

  let log = '';
  /** @type {string[]} */
  let ran = [];
  /**
   * Runs one job's Node steps, as GitHub does: none after a failed one.
   * @param {string} name @param {Record<string, string>} override
   */
  async function runJob(name, override) {
    // Each job has a new machine, with the repo as it's committed.
    if (name !== 'publish' && name !== 'report') {
      rmSync(repo, { recursive: true, force: true });
      cpSync(name === 'read-app' ? installed : committed, repo, { recursive: true });
    }
    const text = job(name);
    /** @type {Record<string, Record<string, string>>} */
    const steps = {};
    const all =
      /\n {4}env:\n((?: {6}.*\n)+)/.exec(`${text.split('\n    steps:\n')[0]}\n`)?.[1] ?? '';
    const jobEnv = pairs(all, 6);
    let ok = true;
    for (const step of scripts(name)) {
      if (step.condition === "steps.setup.outputs.released != 'true'") {
        if (steps.setup.released === 'true') continue;
      } else assert.equal(step.condition, '', step.name);
      ran.push(step.name);
      const output = join(dir, 'output');
      writeFileSync(output, '');
      const file = join(dir, 'step');
      writeFileSync(file, step.script);
      const env = Object.fromEntries(
        Object.entries({ ...jobEnv, ...step.env }).map(([k, v]) => [k, evaluate(v, steps)]),
      );
      const child = spawn(process.execPath, [file], {
        cwd: name === 'publish' || name === 'report' ? dir : repo,
        env: {
          ...{ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
          ...{ GITHUB_API_URL: `http://127.0.0.1:${address.port}`, GITHUB_REPOSITORY: 'octo/demo' },
          ...{ GITHUB_OUTPUT: output, RUNNER_TEMP: temp, ...env },
          ...('POLL_SECONDS' in env ? { POLL_SECONDS: '0', ...override } : {}),
        },
      });
      for (const stream of [child.stdout, child.stderr])
        stream.setEncoding('utf8').on('data', (chunk) => (log += chunk));
      ok = (await new Promise((resolve) => child.on('close', resolve))) === 0;
      steps[step.id] = {};
      for (const line of readFileSync(output, 'utf8').split('\n').filter(Boolean))
        steps[step.id][line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1);
      if (!ok) break;
    }
    // GitHub gives the outputs of a failed job too.
    const outputs = /\n {4}outputs:\n((?: {6}.*\n)+)/.exec(text)?.[1] ?? '';
    jobs[name] = {
      result: ok ? 'success' : 'failure',
      outputs: Object.fromEntries(
        Object.entries(pairs(outputs, 6)).map(([k, v]) => [k, evaluate(v, steps)]),
      ),
    };
  }

  /**
   * Runs the workflow after its first job, whose plan stays as it was.
   * @param {Record<string, string>} [override] such as WAIT_MINUTES
   * @param {{ failedOnly?: boolean, lost?: boolean }} [how] `failedOnly`: GitHub's "Re-run failed
   *   jobs"; `lost`: release-mobile's machine disappears
   */
  async function run(override = {}, { failedOnly = false, lost = false } = {}) {
    log = '';
    ran = [];
    const tags = execFileSync('git', ['tag'], { cwd: committed, encoding: 'utf8' }).split('\n');
    for (const tag of github.tags)
      if (!tags.includes(tag)) execFileSync('git', ['tag', tag], { cwd: committed });
    const before = { ...jobs };
    for (const name of Object.keys(jobs)) delete jobs[name];
    const passed = (/** @type {string} */ name) => jobs[name]?.result === 'success';
    /** @param {string} name @param {boolean} go */
    const next = async (name, go) => {
      if (failedOnly && before[name]?.result === 'success') jobs[name] = before[name];
      else if (go) await runJob(name, override);
      else jobs[name] = { result: 'skipped', outputs: {} };
    };
    await next('read-app', true);
    await next('release-mobile', passed('read-app'));
    if (lost) jobs['release-mobile'] = { result: 'failure', outputs: { results: '' } };
    await next(
      'publish',
      passed('release-mobile') && jobs['release-mobile'].outputs.results !== '',
    );
    const ok = !Object.values(jobs).some((j) => j.result === 'failure');
    if (!ok) {
      await runJob('report', override);
      assert.ok(passed('report'), log);
    }
    const errors = log.split('\n').filter((line) => line.startsWith('::error'));
    return { ok, log, ran, errors };
  }

  const read = (/** @type {string} */ file) => JSON.parse(readFileSync(file, 'utf8'));
  return {
    ...{ run, github, temp, hostile: HOSTILE },
    expo: () => read(expoFile),
    /** @param {Record<string, unknown>} change */
    change: (change) => json(expoFile, { ...read(expoFile), ...change }),
    results: () => JSON.parse(jobs['release-mobile'].outputs.results || 'null'),
    stolen: () => existsSync(join(temp, 'stolen')),
    /** After release-mobile, which must be the last job with a checkout. */
    written: () => read(join(repo, 'apps', 'mobile', 'eas.json')),
    close: () => {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

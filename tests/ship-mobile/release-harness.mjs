// @ts-check
// Runs the job release-mobile of the mobile template's release.yml: its own steps' scripts, in order,
// each with only the environment that the workflow gives it. Expo is eas-stub.mjs and GitHub a local
// server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';

export const workflow = readFileSync(
  join(TEMPLATES_DIR, 'mobile', '.github', 'workflows', 'release.yml'),
  'utf8',
);
export const SHA = 'a'.repeat(40);
export const RUN_URL = 'https://github.com/octo/demo/actions/runs/7';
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

/** @typedef {{ name: string, text: string, condition: string, env: Record<string, string>, script: string }} Step */

/** The steps of release-mobile that are Node scripts. @returns {Step[]} */
export function scripts() {
  const [, steps] = job('release-mobile').split('\n    steps:\n');
  return steps
    .split(/^(?= {6}- )/m)
    .filter((text) => text.includes('        shell: node {0}\n'))
    .map((text) => {
      const env = /\n {8}env:\n((?: {10}.*\n)+)/.exec(text)?.[1] ?? '';
      // Up to a comment about the next step.
      const script = text.split('\n        run: |\n')[1].split(/^ {0,9}\S/m)[0];
      return {
        name: /- name: (.*)/.exec(text)?.[1] ?? '',
        text,
        condition: /\n {8}if: (.*)/.exec(text)?.[1] ?? '',
        env: Object.fromEntries([...env.matchAll(/^ {10}(\w+): (.*)$/gm)].map((m) => [m[1], m[2]])),
        script: script.replace(/^ {10}/gm, ''),
      };
    });
}

/**
 * A checked-out product, Expo and GitHub.
 * @param {{ stores?: string[], mobile?: Record<string, unknown>, expo?: Record<string, unknown>, app?: Record<string, unknown>, github?: Record<string, unknown>, token?: boolean, eas?: unknown }} [options]
 */
export async function world({ stores = ['ios', 'android'], token = true, ...more } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-release-mobile-'));
  const temp = join(dir, 'temp');
  const repo = join(dir, 'repo');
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
  const expo = join(repo, 'apps', 'mobile', 'node_modules', 'expo');
  for (const folder of [bin, join(expo, 'bin'), join(repo, '.factory')])
    mkdirSync(folder, { recursive: true });
  /** @param {string} file @param {unknown} value */
  const json = (file, value) => writeFileSync(file, JSON.stringify(value));
  writeFileSync(
    join(bin, 'run'),
    `import(${JSON.stringify(new URL('eas-stub.mjs', import.meta.url).href)});\n`,
  );
  json(join(expo, 'package.json'), { name: 'expo', version: '58.1.5' });
  writeFileSync(
    join(expo, 'bin', 'cli'),
    `if (process.env.EXPO_TOKEN || process.env.GH_TOKEN) throw new Error('it has a token');\nconsole.log(${JSON.stringify(JSON.stringify(app))});\n`,
  );
  json(join(repo, '.factory', 'product.json'), { platforms: ['mobile'], mobile: settings });
  json(join(repo, 'package.json'), { version: '1.2.0', packageManager: 'pnpm@12.29.0' });
  if (more.eas) json(join(repo, 'apps', 'mobile', 'eas.json'), more.eas);
  else
    copyFileSync(
      join(TEMPLATES_DIR, 'mobile', 'apps', 'mobile', 'eas.json'),
      join(repo, 'apps', 'mobile', 'eas.json'),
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
      else if (path.startsWith('git/ref/tags/'))
        answer(github.tags.includes(path.slice(13)) ? 200 : 404);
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

  /** @type {Record<string, string>} */
  const outputs = {};
  /** What the workflow's expressions are in this run. @param {string} expression */
  const value = (expression) => {
    const text = expression.replace(/^'(.*)'$/, '$1');
    const inner = /^\$\{\{ (.*) \}\}$/.exec(text)?.[1];
    if (!inner) return text;
    /** @type {Record<string, string>} */
    const known = {
      "secrets.EXPO_TOKEN != ''": String(token),
      'secrets.EXPO_TOKEN': token ? 'expo-token' : '',
      'github.token': 'gh-token',
      'steps.setup.outputs.stores': outputs.stores ?? '',
    };
    assert.ok(inner in known, `an expression this harness doesn't know: ${inner}`);
    return known[inner];
  };

  /**
   * Runs the job, as GitHub does: a step after a failed one is skipped.
   * @param {Record<string, string>} [override] such as WAIT_MINUTES
   */
  async function run(override = {}) {
    for (const key of Object.keys(outputs)) delete outputs[key];
    // Each run has a new machine.
    for (const file of ['release.json', 'problems.json']) rmSync(join(temp, file), { force: true });
    let ok = true;
    let failed = false;
    let log = '';
    /** @type {string[]} */
    const ran = [];
    for (const step of scripts()) {
      if (ok === (step.condition === 'failure()')) continue;
      if (step.condition === 'failure()') failed = true;
      else if (step.condition === "steps.setup.outputs.released != 'true'") {
        if (outputs.released === 'true') continue;
      } else assert.equal(step.condition, '', step.name);
      ran.push(step.name);
      const output = join(temp, 'output');
      writeFileSync(output, '');
      const file = join(temp, 'step');
      writeFileSync(file, step.script);
      const env = Object.fromEntries(Object.entries(step.env).map(([k, v]) => [k, value(v)]));
      const child = spawn(process.execPath, [file], {
        cwd: repo,
        env: {
          ...{ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, SHA, VERSION: '1.2.0' },
          ...{ GITHUB_API_URL: `http://127.0.0.1:${address.port}`, GITHUB_REPOSITORY: 'octo/demo' },
          ...{ GITHUB_OUTPUT: output, RUNNER_TEMP: temp, RUN_URL, ...env },
          ...('POLL_SECONDS' in env ? { POLL_SECONDS: '0', ...override } : {}),
        },
      });
      for (const stream of [child.stdout, child.stderr])
        stream.setEncoding('utf8').on('data', (text) => (log += text));
      const passed = (await new Promise((resolve) => child.on('close', resolve))) === 0;
      if (failed) assert.ok(passed, `${step.name}: ${log}`);
      else ok = passed;
      for (const line of readFileSync(output, 'utf8').split('\n').filter(Boolean))
        outputs[line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1);
    }
    const errors = log.split('\n').filter((line) => line.startsWith('::error'));
    return { ok, log, ran, errors };
  }

  const read = (/** @type {string} */ file) => JSON.parse(readFileSync(file, 'utf8'));
  return {
    ...{ run, github, temp, repo },
    expo: () => read(expoFile),
    /** @param {Record<string, unknown>} change */
    change: (change) => json(expoFile, { ...read(expoFile), ...change }),
    results: () =>
      existsSync(join(temp, 'release.json')) ? read(join(temp, 'release.json')) : null,
    written: () => read(join(repo, 'apps', 'mobile', 'eas.json')),
    close: () => {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

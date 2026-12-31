// @ts-check
// Runs the jobs of the extension template's release.yml from the commit to the published release: each step's own
// script, in order, with only the environment that the workflow gives it. GitHub is a local server. The product is
// a small stand-in whose build, check and flows can be told to fail, or a folder with a real one.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';

const APP = join(TEMPLATES_DIR, 'extension', 'apps', 'extension');
export const workflow = readFileSync(
  join(TEMPLATES_DIR, 'extension', '.github', 'workflows', 'release.yml'),
  'utf8',
).replaceAll('\r\n', '\n');
export const REPO = 'octo/demo';
export const PAGE = `https://github.com/${REPO}`;
const BOT = 'github-actions[bot]';

/** The text of one job. @param {string} name */
export function job(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start > 0, `job ${name}`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** The lines `KEY: value` at an indent. @param {string} text @param {number} indent */
const pairs = (text, indent) =>
  Object.fromEntries(
    [...text.matchAll(new RegExp(`^ {${indent}}([\\w-]+): ([^#\\n]*?)(?: +#.*)?$`, 'gm'))].map(
      (m) => [m[1], m[2]],
    ),
  );
/** A block of a job, such as `env`. @param {string} text @param {string} name @param {number} indent */
const block = (text, name, indent) => {
  const at = ' '.repeat(indent);
  const found = new RegExp(`(?:^|\\n)${at}${name}:\\n((?:${at} {2}.*\\n)+)`).exec(`${text}\n`);
  return pairs(found?.[1] ?? '', indent + 2);
};

/** The steps of a job that run a script. @param {string} name */
export function steps(name) {
  return job(name)
    .split('\n    steps:\n')[1]
    .split(/^(?= {6}- )/m)
    .filter((text) => /\n {8}run: /.test(text))
    .map((text) => {
      const [, line, rest] = /\n {8}run: (.*)\n?([^]*)/.exec(text) ?? [];
      // A block ends where the next step's comment starts.
      const script =
        line === '|' ? rest.split(/^ {0,9}\S/m)[0].replace(/^ {10}/gm, '') : `${line}\n`;
      return {
        name: /- name: (.*)/.exec(text)?.[1] ?? '',
        id: /\n {8}id: (.*)/.exec(text)?.[1] ?? '',
        condition: /\n {8}if: (.*)/.exec(text)?.[1] ?? '',
        env: block(text, 'env', 8),
        node: text.includes('\n        shell: node {0}\n'),
        script,
      };
    });
}

/** `bash` alone can be another program on Windows, so this is the one that comes with git. */
const BASH = (() => {
  if (process.platform !== 'win32') return 'bash';
  const git = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
  return join(git, '..', '..', '..', 'bin', 'bash.exe');
})();
/**
 * What the runner has and this machine may not. tar on Windows reads a zip. Playwright's `--with-deps` needs an
 * administrator, so it stays only where CI may use it.
 */
const TOOLS = `
if ! type unzip > /dev/null 2>&1; then
  unzip() { "$SYSTEMROOT/System32/tar.exe" -xf "$2" -C "$4"; }
fi
if ! type jq > /dev/null 2>&1; then
  jq() { node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8"))[process.argv[1].slice(1)])' "$2"; }
fi
if [ -n "\${FAKE_PNPM:-}" ]; then
  pnpm() { node "$FAKE_PNPM" "$@"; }
elif [ "$(uname)" != Linux ] || [ -z "\${CI_LINUX:-}" ]; then
  pnpm() {
    local all=()
    for arg in "$@"; do [ "$arg" = --with-deps ] || all+=("$arg"); done
    command pnpm "\${all[@]}"
  }
fi
`;

/** The stand-ins. FAKE_FAIL names the step that fails. */
const FAKES = {
  'apps/extension/scripts/build.mjs': `import { mkdirSync, writeFileSync } from 'node:fs';
if (process.env.FAKE_FAIL === 'build') { console.error('content.ts is broken'); process.exit(1); }
mkdirSync('apps/extension/dist/icons', { recursive: true });
writeFileSync('apps/extension/dist/manifest.json', '{"manifest_version":3}');
writeFileSync('apps/extension/dist/build-info.json', JSON.stringify({ sha: process.env.FACTORY_SHA }));
writeFileSync('apps/extension/dist/icons/ünï 128.png', Buffer.from([137, 80, 0, 255, 10, 13, 10]));
`,
  'apps/extension/scripts/check-package.mjs': `import { readFileSync, appendFileSync } from 'node:fs';
const [folder, , sha] = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, 'check ' + folder + '\\n');
const built = JSON.parse(readFileSync(folder + '/build-info.json', 'utf8')).sha;
if (process.env.FAKE_FAIL === 'check' || built !== sha) { console.log('{"ok":false}'); process.exit(1); }
`,
};
const PNPM = `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2).join(' ');
const from = process.env.EXTENSION_DIR ?? '';
appendFileSync(process.env.FAKE_LOG, 'pnpm ' + args + (from && ' in ' + from) + '\\n');
if (process.env.GH_TOKEN) throw new Error('it has the token');
if (process.env.FAKE_FAIL === 'install' && args.startsWith('install')) process.exit(1);
if (args.includes('playwright test')) {
  readFileSync(from + '/manifest.json');
  if (process.env.FAKE_FAIL === 'smoke') { console.error('1 failed'); process.exit(1); }
  if (process.env.FAKE_FAIL === 'zip-changed')
    writeFileSync(process.env.RUNNER_TEMP + '/release/demo-v1.1.0.zip', 'other');
}
`;

/**
 * A product at version 1.1.0, whose version 1.0.0 is released, and GitHub.
 * @param {{ product?: string, version?: string, before?: Record<string, unknown> | null, now?: Record<string, unknown> }} [options]
 *   `product`: a real one's folder, with its packages; `before`: the settings at v1.0.0, or null without that release
 */
export async function world({ product, version = '1.1.0', ...more } = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'factory-release-ext-')));
  const repo = product ?? join(dir, 'repo');
  const temp = join(dir, 'temp').replaceAll('\\', '/');
  const logFile = join(dir, 'log');
  const settings = { key: 'k', sites: ['https://www.example.com/*'], permissions: ['storage'] };
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync(
      'git',
      [
        ...['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'],
        ...args,
      ],
      { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
  /** @param {string} file @param {string} text */
  const put = (file, text) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  /** @param {string} at @param {Record<string, unknown>} [change] */
  const commit = (at, change) => {
    const pkg = product
      ? JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
      : { name: 'demo' };
    put('package.json', `${JSON.stringify({ ...pkg, version: at }, null, 2)}\n`);
    if (!product)
      put(
        '.factory/product.json',
        JSON.stringify({ platforms: ['extension'], extension: { ...settings, ...change } }),
      );
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', at);
    return git('rev-parse', 'HEAD');
  };
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(dir, 'pnpm.mjs'), PNPM);
  writeFileSync(join(dir, 'tools.sh'), TOOLS);
  if (!product) {
    git('init', '-q', '-b', 'main');
    for (const [file, text] of Object.entries(FAKES)) put(file, text);
    put('.gitignore', 'dist/\n');
    mkdirSync(join(repo, 'scripts'));
    copyFileSync(
      join(TEMPLATES_DIR, 'common', 'scripts', 'release-plan.mjs'),
      join(repo, 'scripts', 'release-plan.mjs'),
    );
    copyFileSync(
      join(APP, 'scripts', 'zip.mjs'),
      join(repo, 'apps', 'extension', 'scripts', 'zip.mjs'),
    );
  }

  /** @typedef {{ id: number, name: string, data: Buffer }} Asset */
  /** @typedef {{ id: number, tag_name: string, target_commitish: string, draft: boolean, body: string, author: { login: string }, assets: Asset[] }} Release */
  const state = {
    tags: /** @type {Record<string, string>} */ ({}),
    releases: /** @type {Release[]} */ ([]),
    issues: /** @type {any[]} */ ([]),
    body: 'Cars can be hidden.',
    /** Answers that fail, by the start of `METHOD path`: a status, or `lost` for one that worked but isn't heard. */
    fail: /** @type {Record<string, number | 'lost'>} */ ({}),
    /** A file that GitHub keeps wrongly, by the end of its name. */
    spoil: '',
    calls: /** @type {string[]} */ ([]),
    next: 100,
  };
  /** @param {string} tag @param {string} sha @param {Partial<Release>} [change] */
  const release = (tag, sha, change = {}) => {
    const made = {
      ...{ id: (state.next += 1), tag_name: tag, target_commitish: sha, draft: false, body: '' },
      ...{ author: { login: BOT }, assets: /** @type {Asset[]} */ ([]) },
      ...change,
    };
    state.releases.push(made);
    if (!made.draft) state.tags[tag] = sha;
    return made;
  };
  if (more.before !== null) {
    const sha = commit('1.0.0', more.before);
    git('tag', 'v1.0.0');
    release('v1.0.0', sha);
  }
  let sha = commit(version, more.now);

  const server = createServer((req, res) => {
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const data = Buffer.concat(chunks);
      const url = new URL(String(req.url), 'http://x');
      const path = url.pathname.replace(`/repos/${REPO}/`, '');
      const call = `${req.method} ${path}`;
      state.calls.push(call);
      /** @param {number} status @param {unknown} [value] */
      const answer = (status, value) => {
        const forced = Object.entries(state.fail).find(([start]) =>
          `${call}${url.search}`.includes(start),
        )?.[1];
        if (forced === 'lost') return void res.destroy();
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value ?? {}));
      };
      const forced = Object.entries(state.fail).find(([start]) =>
        `${call}${url.search}`.includes(start),
      )?.[1];
      if (req.headers.authorization !== 'Bearer gh-token') return answer(401);
      if (typeof forced === 'number') return answer(forced);
      const json = () => JSON.parse(data.toString());
      const show = (/** @type {Release} */ r) => ({
        ...r,
        html_url: `${PAGE}/releases/tag/${r.tag_name}`,
        upload_url: `http://${req.headers.host}/repos/${REPO}/releases/${r.id}/assets{?name,label}`,
        assets: r.assets.map(({ id, name }) => ({ id, name })),
      });
      const [kind, second = '', third = ''] = path.split('/');
      const one = state.releases.find((r) => String(r.id) === second);
      if (kind === 'commits' && second === 'tags')
        return state.tags[third] ? answer(200, { sha: state.tags[third] }) : answer(422);
      if (kind === 'commits' && third === 'pulls')
        return answer(200, [
          { merge_commit_sha: 'x', body: 'no' },
          { merge_commit_sha: second, body: state.body },
        ]);
      if (path === 'releases' && req.method === 'POST') {
        const { tag_name, target_commitish, draft, body } = json();
        return answer(201, show(release(tag_name, target_commitish, { draft, body })));
      }
      if (path === 'releases') {
        const page = Number(url.searchParams.get('page')) - 1;
        return answer(200, state.releases.map(show).slice(page * 100, page * 100 + 100));
      }
      if (path.startsWith('releases/tags/')) {
        const found = state.releases.find((r) => !r.draft && r.tag_name === third);
        return found ? answer(200, show(found)) : answer(404);
      }
      if (path.startsWith('releases/assets/')) {
        const asset = state.releases.flatMap((r) => r.assets).find((a) => String(a.id) === third);
        return asset ? answer(200, asset.data) : answer(404);
      }
      if (kind === 'releases' && !one) return answer(404);
      if (one && third === 'assets') {
        const name = url.searchParams.get('name') ?? '';
        const kept = state.spoil && name.endsWith(state.spoil) ? data.subarray(1) : data;
        one.assets.push({ id: (state.next += 1), name, data: kept });
        return answer(201);
      }
      if (one && req.method === 'DELETE') {
        state.releases.splice(state.releases.indexOf(one), 1);
        res.writeHead(204);
        return void res.end();
      }
      if (one && req.method === 'PATCH') {
        Object.assign(one, json());
        if (!one.draft) state.tags[one.tag_name] ??= one.target_commitish;
        return answer(200, show(one));
      }
      if (one) return answer(200, show(one));
      if (path === 'issues' && req.method === 'POST') {
        const issue = {
          ...json(),
          number: state.issues.length + 1,
          user: { login: BOT },
          comments: [],
        };
        state.issues.push(issue);
        return answer(201, issue);
      }
      if (path === 'issues') return answer(200, state.issues);
      if (kind === 'issues') {
        const issue = state.issues[Number(second) - 1];
        if (req.method === 'PATCH') Object.assign(issue, json());
        else issue.comments.push(json().body);
        return answer(200, issue);
      }
      return answer(404);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());

  /** @typedef {{ outcome: string, outputs: Record<string, string> }} StepResult */
  /** @type {Record<string, { result: string, outputs: Record<string, string> }>} */
  let jobs = {};
  /**
   * Runs the workflow.
   * @param {{ fail?: string, ref?: string, lost?: boolean, failedOnly?: boolean }} [how] `fail`: the stand-in step that
   *   fails; `ref`: started by hand with it; `lost`: the release job's machine disappears after its steps;
   *   `failedOnly`: GitHub's "Re-run failed jobs"
   */
  async function run({ fail = '', ref, lost = false, failedOnly = false } = {}) {
    let log = '';
    /** @type {string[]} */
    const ran = [];
    writeFileSync(logFile, '');
    /** @type {Record<string, string>} */
    const known = {
      ...{ 'github.sha': sha, 'github.token': 'gh-token', 'github.repository': REPO },
      ...{ 'github.server_url': 'https://github.com', 'github.run_id': '7' },
      ...{ 'github.event_name': ref ? 'workflow_dispatch' : 'push', 'inputs.ref': ref ?? '' },
    };
    /** @param {string} path @param {Record<string, StepResult>} done */
    const value = (path, done) => {
      if (path in known) return known[path];
      const [kind, name, field, output] = path.split('.');
      const from =
        /** @type {{ outcome?: string, result?: string, outputs: Record<string, string> } | undefined} */ (
          kind === 'needs' ? jobs[name] : done[name]
        );
      assert.ok(
        kind === 'needs' || kind === 'steps',
        `an expression this harness doesn't know: ${path}`,
      );
      if (field === 'outputs') return from?.outputs[output] ?? '';
      return from?.result ?? from?.outcome ?? '';
    };
    /** @param {string} text @param {Record<string, StepResult>} done */
    const fill = (text, done) =>
      text
        .replace(/^'(.*)'$/, '$1')
        .replace(/\$\{\{ (.*?) \}\}/g, (_, path) =>
          path === 'toJSON(steps)' ? JSON.stringify(done, null, 2) : value(path, done),
        );
    /** @param {string} text @param {Record<string, StepResult>} done */
    const holds = (text, done) => {
      const code = text.replace(/\b(?:steps|needs|github|inputs)(?:\.[\w-]+)+/g, (path) =>
        JSON.stringify(value(path, done)),
      );
      return !text || new Function('always', `return ${code};`)(() => true);
    };

    /** @param {string} name */
    async function runJob(name) {
      const [head] = job(name).split('\n    steps:\n');
      const env = block(head, 'env', 4);
      /** @type {Record<string, StepResult>} */
      const done = {};
      let ok = true;
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      mkdirSync(temp);
      if (!product)
        rmSync(join(repo, 'apps', 'extension', 'dist'), { recursive: true, force: true });
      for (const step of steps(name)) {
        /** @type {StepResult} */
        const result = { outcome: 'skipped', outputs: {} };
        if (step.id) done[step.id] = result;
        if (!ok || !holds(step.condition, done)) continue;
        ran.push(step.id || step.name);
        assert.ok(!step.script.includes('${{'), step.name);
        const file = join(dir, step.node ? 'step.cjs' : 'step.sh');
        const output = join(dir, 'output');
        writeFileSync(file, step.script);
        writeFileSync(output, '');
        const own = Object.fromEntries(
          Object.entries({ ...env, ...step.env }).map(([k, v]) => [k, fill(v, done)]),
        );
        // Not this machine's own sign-in to GitHub.
        const outside = { ...process.env };
        for (const name of ['GH_TOKEN', 'GITHUB_TOKEN']) delete outside[name];
        const child = spawn(
          step.node ? process.execPath : BASH,
          step.node ? [file] : ['--noprofile', '--norc', '-eo', 'pipefail', file],
          {
            cwd: repo,
            env: {
              ...outside,
              ...{ GITHUB_API_URL: `http://127.0.0.1:${address.port}`, GITHUB_REPOSITORY: REPO },
              ...{ GITHUB_OUTPUT: output, RUNNER_TEMP: temp, CI: 'true' },
              ...{
                BASH_ENV: join(dir, 'tools.sh').replaceAll('\\', '/'),
                FAKE_LOG: logFile,
                FAKE_FAIL: fail,
              },
              ...{ FAKE_PNPM: product ? '' : join(dir, 'pnpm.mjs') },
              ...{ CI_LINUX: process.env.CI && process.platform === 'linux' ? '1' : '' },
              PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
              ...own,
            },
          },
        );
        for (const stream of [child.stdout, child.stderr])
          stream.setEncoding('utf8').on('data', (chunk) => (log += chunk));
        ok = (await new Promise((resolve) => child.on('close', resolve))) === 0;
        result.outcome = ok ? 'success' : 'failure';
        for (const line of readFileSync(output, 'utf8').split('\n').filter(Boolean))
          result.outputs[line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1);
      }
      const outputs = Object.entries(block(head, 'outputs', 4)).map(([k, v]) => [k, fill(v, done)]);
      jobs[name] = { result: ok ? 'success' : 'failure', outputs: Object.fromEntries(outputs) };
    }

    const before = jobs;
    jobs = {};
    for (const [, name] of workflow
      .slice(workflow.indexOf('\njobs:\n'))
      .matchAll(/^ {2}([\w-]+):$/gm)) {
      const [head] = job(name).split('\n    steps:\n');
      const needs = (/\n {4}needs: \[?([^\]\n]*)/.exec(head)?.[1] ?? '')
        .split(', ')
        .filter(Boolean);
      const condition = /\n {4}if: (.*)/.exec(head)?.[1] ?? '';
      const go =
        condition.includes('always()') || needs.every((one) => jobs[one].result === 'success');
      // GitHub also runs what depends on a job that it runs again.
      const kept = needs.every((one) => jobs[one] === before[one]);
      if (failedOnly && kept && before[name]?.result === 'success') jobs[name] = before[name];
      else if (go && holds(condition, {})) await runJob(name);
      else jobs[name] = { result: 'skipped', outputs: {} };
      if (lost && name === 'release-extension') jobs[name] = { result: 'failure', outputs: {} };
    }
    const failed = Object.entries(jobs).filter(([, one]) => one.result === 'failure');
    return {
      ...{ ok: failed.length === 0, failed: failed.map(([name]) => name), log, ran, jobs },
      errors: log.split('\n').filter((line) => line.startsWith('::error')),
      fakes: existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n') : [],
    };
  }

  return {
    ...{ run, state, release, git, repo, temp, dir },
    sha: () => sha,
    /** Another commit on main. @param {string} at @param {Record<string, unknown>} [change] */
    merge: (at, change) => (sha = commit(at, change)),
    mine: (tag = `v${version}`) => state.releases.filter((r) => r.tag_name === tag),
    close: () => {
      server.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

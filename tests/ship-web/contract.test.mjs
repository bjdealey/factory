// @ts-check
// T30: the ship contract (schema and the web contract) and its `preview` step for web,
// preview-web.mjs, against a stub staging server.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cloud, removeClouds } from '../fixtures/gh-rest/cloud.mjs';
import { networkBlocks } from '../../plugins/factory/scripts/lib/staging-url.mjs';
import { validate } from '../../plugins/factory/scripts/lib/schema.mjs';

after(removeClouds);

const ROOT = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
const schema = JSON.parse(readFileSync(join(ROOT, 'schemas', 'contract.schema.json'), 'utf8'));
const contract = JSON.parse(readFileSync(join(ROOT, 'ship', 'web', 'contract.json'), 'utf8'));
const PREVIEW = join(ROOT, 'scripts', 'preview-web.mjs');
const GH_STUB = fileURLToPath(new URL('./gh-variable-stub.mjs', import.meta.url));
const SHA = '89abcdef0123456789abcdef0123456789abcdef';

describe('ship contract', () => {
  it('the web contract matches the schema', () => {
    assert.deepEqual(validate(schema, contract), []);
  });

  it('the schema rejects contracts that would let an agent release or roll back', () => {
    const bad = [
      { ...contract, release: { ...contract.release, runner: 'agent' } },
      { ...contract, release: { ...contract.release, environment: 'staging' } },
      { ...contract, rollback: { ...contract.rollback, who: 'claude' } },
      { ...contract, preview: { ...contract.preview, waitMinutes: 0 } },
      { ...contract, extra: true },
      Object.fromEntries(Object.entries(contract).filter(([k]) => k !== 'smoke')),
    ];
    for (const value of bad)
      assert.notDeepEqual(validate(schema, value), [], JSON.stringify(value));
  });

  it('points at things that exist: the skill, the scripts and the release job', () => {
    assert.ok(existsSync(join(ROOT, 'skills', contract.skill, 'SKILL.md')));
    assert.ok(contract.preview.run.includes('${CLAUDE_PLUGIN_ROOT}/scripts/preview-web.mjs'));
    assert.ok(existsSync(PREVIEW));
    const web = join(ROOT, 'templates', 'web');
    assert.ok(existsSync(join(web, contract.smoke.run[1])));
    const workflow = readFileSync(join(web, contract.release.workflow), 'utf8');
    assert.match(workflow, new RegExp(`\\n  ${contract.release.job}:\\n`));
    assert.match(workflow, /environment:\n {6}name: production\n/);
    assert.equal(contract.preview.waitMinutes, 15);
  });
});

/** What the stub staging server reports. */
const staging = { sha: SHA, switchTo: '' };
/** @type {import('node:http').Server} */
let server;
let url = '';

before(async () => {
  server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', sha: staging.sha, version: '0.1.0' }));
    if (staging.switchTo) {
      staging.sha = staging.switchTo;
      staging.switchTo = '';
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  url = `http://127.0.0.1:${address.port}`;
});
after(() => server.close());

/**
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env]
 */
async function preview(args, env = {}) {
  const options = {
    timeout: 30_000,
    env: { ...process.env, STAGING_URL: '', FACTORY_GH_BIN: GH_STUB, ...env },
  };
  try {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [PREVIEW, ...args],
      options,
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = /** @type {{ code: number, stdout: string, stderr: string }} */ (error);
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

describe('preview-web.mjs', () => {
  const fast = ['--interval', '0.1'];

  it('reports ready, in the contract’s shape, once staging runs the SHA', async () => {
    Object.assign(staging, { sha: '0'.repeat(40), switchTo: SHA });
    const r = await preview(['--sha', SHA, '--url', url, ...fast]);
    assert.equal(r.code, 0, r.stderr);
    const result = JSON.parse(r.stdout);
    assert.deepEqual(validate(schema.$defs.previewResult, result), []);
    assert.deepEqual(
      { kind: result.kind, url: result.url, sha: result.sha, ready: result.ready },
      { kind: 'url', url, sha: SHA, ready: true },
    );
  });

  it('reports not ready, with what it saw, when the timeout passes', async () => {
    Object.assign(staging, { sha: '0'.repeat(40), switchTo: '' });
    const r = await preview(['--sha', SHA, '--url', url, '--timeout', '1', ...fast]);
    assert.equal(r.code, 1);
    const result = JSON.parse(r.stdout);
    assert.deepEqual(validate(schema.$defs.previewResult, result), []);
    assert.equal(result.ready, false);
    assert.match(result.detail, /reports 0{40}, waiting for/);
  });

  it('finds staging from $STAGING_URL, or else the repo’s STAGING_URL variable', async () => {
    Object.assign(staging, { sha: SHA, switchTo: '' });
    const fromEnv = await preview(['--sha', SHA, ...fast], { STAGING_URL: url });
    assert.equal(JSON.parse(fromEnv.stdout).url, url);
    const fromRepo = await preview(['--sha', SHA, '--repo', 'o/p', ...fast], {
      GH_STUB_STAGING_URL: url,
    });
    assert.equal(fromRepo.code, 0, fromRepo.stderr);
    assert.equal(JSON.parse(fromRepo.stdout).url, url);
  });

  it('without --sha, checks staging answers at all (the setup step’s check)', async () => {
    Object.assign(staging, { sha: 'anything', switchTo: '' });
    const r = await preview(['--url', url, '--timeout', '0']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).ready, true);
  });

  const PROXY = 'Access to this GitHub Actions path is not permitted through this proxy.';
  const UNREADABLE = {
    '/actions/variables/STAGING_URL': { status: 403, body: { message: PROXY } },
  };
  const APP = 'https://app-staging-1a2b.up.railway.app';
  const deployment = (/** @type {number} */ id, environment = 'staging') => ({ id, environment });
  const status = (/** @type {string} */ environment_url, state = 'success') => ({
    ...{ state, environment_url },
  });
  /** @param {string[]} args @param {Record<string, unknown>} answers @param {NodeJS.ProcessEnv} [env] */
  const inCloud = async (args, answers, env = {}) => {
    const gh = cloud({ ...UNREADABLE, ...answers });
    const out = await preview(['--repo', 'octo/todo-app', ...args], {
      ...gh.env,
      STAGING_URL: '',
      ...env,
    });
    return { ...out, calls: gh.calls(), writes: gh.writes() };
  };

  it('in a cloud session, takes the newest staging deployment that worked', async () => {
    const found = await inCloud(['--print-url'], {
      '/deployments': [
        ...[deployment(3), deployment(9), deployment(7), deployment(8)],
        ...[deployment(11, 'production'), deployment(12, 'todo-app / staging')],
      ],
      '/deployments/12/statuses': [status('https://app-other.up.railway.app')],
      '/deployments/11/statuses': [status('https://app-production-9.up.railway.app')],
      '/deployments/9/statuses': [status('https://app-failed.up.railway.app', 'failure')],
      '/deployments/8/statuses': [
        status('https://railway.com/project/x'),
        status('http://app-staging-plain.up.railway.app'),
        status('https://app.up.railway.app.example.com'),
        status('https://me:pw@app-staging-login.up.railway.app'),
        status('https://app-staging-port.up.railway.app:8443'),
        { state: 'success' },
      ],
      '/deployments/7/statuses': [status('', 'inactive'), status(`${APP}/some/page?x=1`)],
      '/deployments/3/statuses': [status('https://app-staging-old.up.railway.app')],
    });
    assert.equal(found.code, 0, found.stderr);
    assert.equal(found.stdout, `${APP}\n`);
    const own = await inCloud(['--print-url'], {}, { STAGING_URL: url });
    assert.equal(own.stdout, `${url}\n`);
    assert.deepEqual(own.calls, [], 'STAGING_URL needs no lookup');
  });

  it('exits 3 for a STAGING_URL that is no address', async () => {
    const out = await inCloud(['--sha', SHA], {}, { STAGING_URL: 'https://[' });
    assert.deepEqual([out.code, out.stdout], [3, '']);
  });

  it('asks the proxy only when requests go through it, and never waits long', async () => {
    const proxy = createServer();
    proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (proxy.address());
    const HTTPS_PROXY = `http://me:100%@127.0.0.1:${port}`;
    try {
      assert.equal(await networkBlocks(APP, { HTTPS_PROXY }), true);
      for (const NO_PROXY of ['*', 'a.com,.railway.app', '*.UP.railway.app', '*railway.app:443']) {
        assert.equal(await networkBlocks(APP, { HTTPS_PROXY, NO_PROXY }), false, NO_PROXY);
      }
      for (const NO_PROXY of ['railway.app', 'way.app', '.railway.app:8443']) {
        assert.equal(await networkBlocks(APP, { HTTPS_PROXY, NO_PROXY }), true, NO_PROXY);
      }
      assert.equal(await networkBlocks(APP, {}), false);
    } finally {
      proxy.close();
    }
  });

  it('exits 3 when no deployment has an address, and 4 when GitHub fails', async () => {
    const none = await inCloud(['--print-url'], { '/deployments': [] });
    assert.deepEqual([none.code, none.stdout], [3, '']);
    assert.match(none.stderr, /no staging address: STAGING_URL is not set/);
    const down = { '/deployments': { status: 502, body: { message: 'Bad Gateway' } } };
    assert.equal((await inCloud(['--print-url'], down)).code, 4);
  });

  it('says at once when the network blocks staging, and only then', async () => {
    let answer = 'HTTP/1.1 403 Forbidden\r\n\r\n';
    /** @type {string[]} */
    const asked = [];
    const proxy = createServer();
    proxy.on('connect', (req, socket) => {
      asked.push(String(req.url));
      socket.on('error', () => {});
      socket.end(answer);
    });
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', () => resolve(undefined)));
    const at = /** @type {import('node:net').AddressInfo} */ (proxy.address());
    const HTTPS_PROXY = `http://127.0.0.1:${at.port}`;
    const env = {
      STAGING_URL: APP,
      HTTPS_PROXY,
      https_proxy: HTTPS_PROXY,
      NO_PROXY: '',
      no_proxy: '',
    };
    try {
      const started = Date.now();
      const blocked = JSON.parse((await inCloud(['--sha', SHA], {}, env)).stdout);
      assert.ok(Date.now() - started < 20_000, 'it does not wait for staging');
      assert.deepEqual(validate(schema.$defs.previewResult, blocked), []);
      assert.equal(blocked.problem, 'network');
      assert.match(blocked.detail, /network doesn't allow app-staging-1a2b\.up\.railway\.app$/);
      assert.deepEqual(asked, ['app-staging-1a2b.up.railway.app:443']);
      // The request itself goes through the proxy too, and trouble there isn't a "no".
      answer = 'HTTP/1.1 502 Bad Gateway\r\n\r\n';
      const trouble = JSON.parse((await inCloud(['--sha', SHA, '--timeout', '0'], {}, env)).stdout);
      assert.equal(trouble.problem, undefined);
      assert.ok(asked.length >= 3, 'fetch used the proxy');
    } finally {
      proxy.close();
    }
  });

  it('tells a wrong address from staging that runs another commit', async () => {
    const at = ['--url', url, '--sha', SHA, '--timeout', '0'];
    Object.assign(staging, { sha: '0'.repeat(40), switchTo: '' });
    const older = JSON.parse((await preview(at)).stdout);
    assert.deepEqual([older.problem, older.seen], [undefined, '0'.repeat(40)]);
    assert.deepEqual(validate(schema.$defs.previewResult, older), []);
    Object.assign(staging, { sha: '' });
    assert.equal(JSON.parse((await preview(at)).stdout).problem, 'address');
  });

  it('blames the address only for an answer that is not this app, never for staging being down', async () => {
    /** @type {(number | string)[]} */
    let answers = [];
    const app = createServer((_req, res) => {
      const next = answers.length > 1 ? answers.shift() : answers[0];
      res.writeHead(typeof next === 'number' ? next : 200, { 'content-type': 'application/json' });
      res.end(typeof next === 'number' ? '{}' : JSON.stringify({ status: 'ok', sha: next }));
    });
    await new Promise((resolve) => app.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (app.address());
    const ask = async (/** @type {(number | string)[]} */ list, timeout = '0') => {
      answers = list;
      const args = ['--url', `http://127.0.0.1:${port}`, '--sha', SHA, '--timeout', timeout];
      return JSON.parse((await preview([...args, '--interval', '0.1'])).stdout);
    };
    try {
      assert.equal((await ask([502])).problem, undefined);
      assert.equal((await ask([404])).problem, 'address');
      // It ran an older commit before it went away, so the address was right.
      const older = await ask(['1234567890', 404], '1');
      assert.deepEqual([older.problem, older.seen], [undefined, '1234567890']);
    } finally {
      app.close();
    }
    const gone = await preview([
      '--url',
      `http://127.0.0.1:${port}`,
      '--sha',
      SHA,
      '--timeout',
      '0',
    ]);
    assert.equal(JSON.parse(gone.stdout).problem, undefined);
  });

  it('exits 3 when the repo has no STAGING_URL yet, and 2 on bad usage', async () => {
    const missing = await preview(['--sha', SHA, '--repo', 'o/p']);
    assert.equal(missing.code, 3);
    assert.match(missing.stderr, /no STAGING_URL variable yet.*\/factory:setup/);
    for (const args of [
      ['--sha', 'HEAD'],
      ['--url', 'ftp://x'],
      ['--url', 'https://['],
      ['--repo', 'nope'],
      ['--timeout', '-1'],
      ['--what'],
    ]) {
      assert.equal((await preview(args)).code, 2, JSON.stringify(args));
    }
  });
});

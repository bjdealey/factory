// @ts-check
// #42: the web template's staging Sentry check, against stub staging and Sentry servers, and the
// shape of the workflows that run it. The servers run in this process, so the script is an async
// child.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';
import {
  checkStaging,
  TIMEOUT_SECONDS,
} from '../../plugins/factory/templates/web/scripts/staging-sentry.mjs';

const WEB = join(TEMPLATES_DIR, 'web');
const SCRIPT = join(WEB, 'scripts', 'staging-sentry.mjs');
const SHA = '0123456789abcdef0123456789abcdef01234567';
const TOKEN = 'token-that-must-stay-private';

/** @param {string} id @param {Record<string, string>} [tags] */
const event = (id, tags = {}) => ({
  id: `e${id}`,
  title: `Error: factory staging check ${id} event-data-title`,
  message: 'event-data-message',
  user: { email: 'event-data@example.com' },
  tags: Object.entries({
    release: SHA,
    environment: 'staging',
    server_name: 'event-data-server',
    ...tags,
  }).map(([key, value]) => ({
    key,
    value,
  })),
});

/** What the stubs do; each test changes it. */
const state = {
  sha: SHA,
  post: [202],
  /** @type {any[][]} */
  pages: [[]],
  /** Reads of Sentry that find nothing before `pages` counts. */
  late: 0,
  sentry: 200,
  /** Good answers before `sentry` applies. */
  good: 0,
  slowMs: 0,
  next: '',
};
/** @type {{ staging: string[], sentry: string[], auth: string[], elsewhere: string[] }} */
const seen = { staging: [], sentry: [], auth: [], elsewhere: [] };
/** @type {import('node:http').Server[]} */
const servers = [];
let staging = '';
let sentry = '';
let elsewhere = '';
/** An address where nothing listens. */
let closed = '';

/** @param {import('node:http').RequestListener} listener */
async function listen(listener) {
  const server = createServer(listener);
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

before(async () => {
  staging = await listen((req, res) => {
    seen.staging.push(`${req.method} ${req.url}`);
    const json = { 'content-type': 'application/json' };
    if (req.url === '/healthz') {
      res.writeHead(200, json);
      res.end(JSON.stringify({ status: 'ok', sha: state.sha, version: '1.0.0' }));
      return;
    }
    const code = state.post.length > 1 ? state.post.shift() : state.post[0];
    if (code === 0) return; // never answers
    res.writeHead(code ?? 500, json);
    res.end('{}');
  });
  sentry = await listen((req, res) => {
    const url = new URL(req.url ?? '', 'http://stub');
    seen.sentry.push(url.pathname);
    seen.auth.push(req.headers.authorization ?? '');
    const page = Number(url.searchParams.get('cursor') ?? 0);
    const waiting = state.late > 0;
    if (waiting) state.late -= 1;
    const next = page + 1 < state.pages.length && !waiting;
    const status = state.good > 0 ? 200 : state.sentry;
    state.good -= 1;
    res.writeHead(status, {
      'content-type': 'application/json',
      link: `<${state.next || sentry}${url.pathname}?cursor=${page + 1}>; rel="next"; results="${next}"; cursor="${page + 1}"`,
    });
    setTimeout(() => res.end(JSON.stringify(waiting ? [] : state.pages[page])), state.slowMs);
  });
  elsewhere = await listen((req, res) => {
    seen.elsewhere.push(req.url ?? '');
    res.end('[]');
  });
  closed = await listen(() => {});
  await new Promise((resolve) => servers.pop()?.close(resolve));
});

after(() =>
  servers.forEach((server) => {
    server.close();
    server.closeAllConnections();
  }),
);

beforeEach(() => {
  Object.assign(state, {
    sha: SHA,
    post: [202],
    pages: [[event('42')]],
    late: 0,
    sentry: 200,
    good: 0,
    slowMs: 0,
    next: '',
  });
  Object.assign(seen, { staging: [], sentry: [], auth: [], elsewhere: [] });
});

/**
 * @param {{ args?: string[], env?: Record<string, string> }} [options]
 * @returns {Promise<{ code: number, out: string }>}
 */
function check({ args = ['--sha', SHA, '--id', '42'], env = {} } = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [SCRIPT, ...args, '--timeout', '1', '--interval', '0.05'],
      {
        env: {
          ...process.env,
          STAGING_URL: staging,
          SENTRY_URL: sentry,
          SENTRY_ORG: 'acme',
          SENTRY_PROJECT: 'web',
          SENTRY_READ_TOKEN: TOKEN,
          ...env,
        },
      },
      (err, stdout, stderr) => {
        const out = `${stdout}${stderr}`;
        // Whatever happened, the log is public.
        for (const text of [TOKEN, 'event-data', new URL(staging).host, new URL(closed).host]) {
          assert.ok(!out.includes(text), `the log holds ${text}:\n${out}`);
        }
        assert.equal(out.match(/^::(?:error|warning|notice)/gm)?.length ?? 0, 1, out);
        resolve({ code: err ? Number(err.code) : 0, out });
      },
    );
  });
}

describe('staging-sentry.mjs', () => {
  /** What checkStaging takes, for the tests that call it here. @type {any} */
  let direct;
  beforeEach(() => {
    direct = {
      sha: SHA,
      id: '42',
      stagingUrl: staging,
      sentryUrl: sentry,
      org: 'acme',
      project: 'web',
      token: TOKEN,
    };
  });

  it('passes once Sentry returns the event with the release and environment', async () => {
    state.late = 2;
    const { code, out } = await check();
    assert.equal(code, 0, out);
    assert.deepEqual(seen.staging, ['GET /healthz', 'POST /api/debug-sentry?id=42']);
    assert.ok(seen.sentry.every((path) => path === '/api/0/projects/acme/web/events/'));
    assert.ok(seen.auth.every((header) => header === `Bearer ${TOKEN}`));
  });

  it('looks past the first page, and takes no other id for its own', async () => {
    state.pages = [[event('420'), event('142')], [event('42')]];
    assert.equal((await check()).code, 0);
    state.pages = [[event('420'), event('142')]];
    const { code, out } = await check();
    assert.equal(code, 1);
    assert.match(out, /didn't arrive/);
  });

  it('never follows a next page to another host, which would get the token', async () => {
    state.pages = [[], []];
    state.next = elsewhere;
    assert.equal((await check()).code, 1);
    assert.ok(seen.sentry.length > 0);
    assert.deepEqual(seen.elsewhere, []);
  });

  it('stops at its deadline, even with slow pages left to read', async () => {
    state.pages = [[], [], [], [], []];
    state.slowMs = 600;
    const start = Date.now();
    const { code } = await checkStaging({ ...direct, timeoutMs: 1000, intervalMs: 50 });
    const ms = Date.now() - start;
    assert.notEqual(code, 0);
    assert.ok(ms < 1500, `took ${ms} ms; reading every page takes 3000`);
  });

  it('reports a missing event despite a hiccup at the end, but not after a long outage', async () => {
    const looks = async (/** @type {number} */ failing) => {
      Object.assign(state, { pages: [[]], good: 1, sentry: 503, post: [202] });
      seen.sentry = [];
      const { code } = await checkStaging({
        ...direct,
        timeoutMs: 250 * failing + 125,
        intervalMs: 250,
      });
      assert.equal(seen.sentry.length, failing + 1);
      return code;
    };
    assert.equal(await looks(2), 1);
    assert.equal(await looks(4), 3);
  });

  it('fails on the wrong release or environment, naming which', async () => {
    state.pages = [[event('42', { release: 'event-data-release' })]];
    let result = await check();
    assert.equal(result.code, 1);
    assert.match(result.out, /^::error .*wrong release/m);
    state.pages = [[event('42', { environment: 'event-data-environment' })]];
    result = await check();
    assert.equal(result.code, 1);
    assert.match(result.out, /^::error .*wrong environment/m);
  });

  it('fails without a test event when staging runs another commit', async () => {
    state.sha = 'f'.repeat(40);
    const { code, out } = await check();
    assert.equal(code, 1);
    assert.match(out, /another commit/);
    assert.deepEqual(seen.staging, ['GET /healthz']);
  });

  it('tries again after 429, and fails if that lasts', async () => {
    state.post = [429, 429, 202];
    assert.equal((await check()).code, 0);
    state.post = [429];
    const { code, out } = await check();
    assert.equal(code, 1);
    assert.match(out, /429.*[Rr]edeploy/);
  });

  it('still blames the 429s when the deadline cuts the last try off', async () => {
    state.post = [429, 0];
    const { code, detail } = await checkStaging({ ...direct, timeoutMs: 400, intervalMs: 50 });
    assert.equal(code, 1);
    assert.match(detail, /kept answering 429/);
  });

  it('fails when staging has no test route or cannot be reached', async () => {
    state.post = [404];
    let result = await check();
    assert.equal(result.code, 1);
    assert.match(result.out, /no test route/);
    result = await check({ env: { STAGING_URL: closed } });
    assert.equal(result.code, 1);
    assert.match(result.out, /staging can't be reached/i);
  });

  it('exits 3 when Sentry refuses the token or cannot be reached', async () => {
    for (const status of [401, 403, 503]) {
      state.sentry = status;
      const { code, out } = await check();
      assert.equal(code, 3, out);
      assert.match(out, /^::warning title=sentry-unreadable::/m);
    }
    const { code } = await check({ env: { SENTRY_URL: closed } });
    assert.equal(code, 3);
  });

  it('exits 2 for a wrong project, a missing setting or bad usage', async () => {
    state.sentry = 404;
    assert.equal((await check()).code, 2);
    for (const name of ['STAGING_URL', 'SENTRY_ORG', 'SENTRY_PROJECT', 'SENTRY_READ_TOKEN']) {
      const { code, out } = await check({ env: { [name]: '' } });
      assert.equal(code, 2);
      assert.match(out, new RegExp(name));
    }
    assert.equal((await check({ env: { SENTRY_URL: 'http://example.com' } })).code, 2);
    for (const args of [[], ['--sha', 'abc1234', '--id', '1'], ['--sha', SHA, '--id', 'x']]) {
      assert.equal((await check({ args })).code, 2, args.join(' '));
    }
  });
});

describe('staging-sentry workflows', () => {
  const read = (/** @type {string} */ name) =>
    readFileSync(join(WEB, '.github', 'workflows', name), 'utf8').replaceAll('\r\n', '\n');
  const start = read('staging-sentry.yml');
  const run = read('staging-sentry-run.yml');

  /** The triggers in a workflow's `on:` block. @param {string} text */
  const triggers = (text) => {
    const block = text.slice(text.indexOf('\non:\n'), text.indexOf('\npermissions:'));
    return [...block.matchAll(/^ {2}([\w-]+):/gm)].map((match) => match[1]);
  };

  it('starts only by hand or from Verify, with the commit it checks', () => {
    assert.match(start, /^name: staging-sentry$/m);
    assert.match(start, /^run-name: staging-sentry \$\{\{ inputs\.sha \}\}$/m);
    assert.match(start, /\non:\n {2}workflow_dispatch:\n {4}inputs:\n {6}sha:\n/);
    assert.match(start, /required: true/);
    assert.deepEqual(triggers(start), ['workflow_dispatch']);
    assert.match(run, /\non:\n {2}workflow_call:\n/);
    assert.deepEqual(triggers(run), ['workflow_call']);
  });

  it('can only read, and puts no input or setting into the shell', () => {
    for (const text of [start, run]) {
      assert.match(text, /^permissions:\n {2}contents: read\n/m);
      assert.doesNotMatch(text, /: write/);
    }
    const script = run.slice(run.indexOf('run: |'));
    assert.doesNotMatch(script, /\$\{\{/);
    assert.match(run, /SHA: \$\{\{ inputs\.sha \}\}/);
  });

  it('hands the staging address on as a secret, because the log prints variables', () => {
    assert.match(start, /secrets:\n(?: {6}.*\n)* {6}STAGING_URL: \$\{\{ vars\.STAGING_URL \}\}/);
    assert.match(run, /STAGING_URL: \$\{\{ secrets\.STAGING_URL \}\}/);
    assert.doesNotMatch(run, /vars\.STAGING_URL/);
  });

  it('polls for the 3 minutes the script allows by default', () => {
    assert.equal(TIMEOUT_SECONDS, 180);
    assert.doesNotMatch(run, /--timeout/);
  });

  it('passes when only Sentry could not be read', () => {
    assert.match(run, /if \[ "\$code" -eq 3 \]; then exit 0; fi\n\s+exit "\$code"/);
  });
});

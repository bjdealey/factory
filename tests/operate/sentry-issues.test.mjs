// @ts-check
// The Sentry poller against a fake Sentry and GitHub. The fixtures follow the shape of Sentry's
// "list a project's issues" API and GitHub's issues API.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { redact } from '../../plugins/factory/guard/lib/redact.mjs';
import {
  BOT,
  PollError,
  configFrom,
  nextPage,
  poll,
  renderIssue,
  scrub,
} from '../../plugins/factory/templates/operate/scripts/sentry-issues.mjs';

const SENTRY = 'https://sentry.io';
const GITHUB = 'https://api.github.com';
const SCRIPT = fileURLToPath(
  new URL('../../plugins/factory/templates/operate/scripts/sentry-issues.mjs', import.meta.url),
);
const REDACT = fileURLToPath(
  new URL('../../plugins/factory/guard/lib/redact.mjs', import.meta.url),
);
// Built at runtime, so no file holds something that looks like a real token.
const TOKEN = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
/** @param {string} name */
const fixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8').replace(
      /__GITHUB_TOKEN__/g,
      TOKEN,
    ),
  );
const { config } = configFrom({
  SENTRY_READ_TOKEN: 'sentry-read-token',
  SENTRY_ORG: 'acme',
  SENTRY_PROJECT: 'web',
  GITHUB_REPOSITORY: 'o/r',
  GITHUB_TOKEN: 'github-token',
});

/**
 * A fake Sentry and GitHub that record every request.
 * @param {{ pages?: any[][], issues?: any[], sentryStatus?: number, nextLink?: (page: number) => string }} [options]
 */
function fakeApis(options = {}) {
  const pages = options.pages ?? fixture('sentry-issues.json').pages;
  /** @type {any[]} */
  const issues = structuredClone(options.issues ?? fixture('github-sentry-issues.json'));
  /** @type {{ origin: string, path: string, method: string, auth: string, body?: any }[]} */
  const requests = [];
  /** @type {{ issue: number, body: string }[]} */
  const comments = [];
  let next = 100;
  /** @type {typeof globalThis.fetch} */
  const fakeFetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const headers = /** @type {Record<string, string>} */ (init.headers ?? {});
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({
      origin: url.origin,
      path: url.pathname,
      method,
      auth: headers.Authorization,
      body,
    });
    if (url.origin === SENTRY) {
      if (options.sentryStatus)
        return new Response('{"detail":"no"}', { status: options.sentryStatus });
      const page = Number(url.searchParams.get('cursor') ?? 0);
      const link =
        options.nextLink?.(page) ??
        (pages[page + 1]
          ? `<${SENTRY}/api/0/projects/acme/web/issues/?cursor=${page - 1}>; rel="previous"; results="false"; cursor="x", <${SENTRY}/api/0/projects/acme/web/issues/?cursor=${page + 1}>; rel="next"; results="true"; cursor="${page + 1}"`
          : `<${SENTRY}/api/0/projects/acme/web/issues/?cursor=${page + 1}>; rel="next"; results="false"; cursor="${page + 1}"`);
      return Response.json(pages[page] ?? [], { headers: { link } });
    }
    assert.equal(url.origin, GITHUB, `unexpected host ${url.origin}`);
    const number = Number(/\/issues\/(\d+)/.exec(url.pathname)?.[1]);
    if (method === 'GET' && url.pathname === '/repos/o/r/issues') {
      const label = url.searchParams.get('labels');
      return Response.json(
        issues.filter((i) => i.labels.some((/** @type {any} */ l) => l.name === label)),
      );
    }
    if (method === 'POST' && url.pathname === '/repos/o/r/issues') {
      const created = {
        number: next++,
        state: 'open',
        state_reason: null,
        closed_at: null,
        title: body.title,
        body: body.body,
        user: { login: BOT },
        labels: body.labels.map((/** @type {string} */ name) => ({ name })),
      };
      issues.push(created);
      return Response.json(created, { status: 201 });
    }
    if (method === 'PATCH' && number) {
      const issue = issues.find((i) => i.number === number);
      Object.assign(issue, body, { state_reason: null, closed_at: null });
      return Response.json(issue);
    }
    if (method === 'POST' && url.pathname.endsWith('/comments')) {
      comments.push({ issue: number, body: body.body });
      return Response.json({ id: 1 }, { status: 201 });
    }
    return new Response('not found', { status: 404 });
  };
  return { fetch: fakeFetch, requests, issues, comments };
}

describe('poll', () => {
  it('opens one issue for each new Sentry issue, and reopens one that came back', async () => {
    const apis = fakeApis();
    const summary = await poll({ config, fetch: apis.fetch, redact });
    assert.deepEqual(summary.created, [100, 101, 102], 'WEB-1, WEB-7 and WEB-8 (page 2)');
    assert.deepEqual(summary.reopened, [11], 'WEB-3: closed as completed, seen again since');
    assert.equal(summary.tracked, 1, 'WEB-2 already has an open issue');
    assert.equal(summary.skipped.length, 1, 'the issue with an unexpected id');
    const created = apis.issues.filter((i) => i.number >= 100);
    for (const issue of created) {
      assert.deepEqual(issue.labels, [{ name: 'sentry' }]);
      assert.match(issue.body, /^<!-- factory:sentry-id \d+ -->/);
      assert.match(issue.body, /Untrusted data from Sentry/);
      assert.ok(issue.title.length <= 200, issue.title);
    }
    assert.equal(
      created[0].title,
      '[sentry] TypeError in fetchProfile([redacted]) in api/users/[email] (WEB-1)',
    );
    assert.match(
      created[0].body,
      /\*\*\[WEB-1\]\(https:\/\/acme\.sentry\.io\/issues\/4001\/\)\*\* in Sentry: `error` level, 12 events from 3 users/,
    );
    assert.match(
      created[1].title,
      /^\[sentry\] Message in GET \/checkout\/confirm\/.*… \(WEB-7\)$/,
    );
    assert.deepEqual(
      apis.comments.map((c) => c.issue),
      [11],
    );
    assert.match(
      apis.comments[0].body,
      /Sentry saw WEB-3 again at 2026-12-16T06:00:00Z.*Sentry marks it as regressed\./,
    );
  });

  it('copies no error message, email, token or query string into GitHub', async () => {
    const apis = fakeApis();
    await poll({ config, fetch: apis.fetch, redact });
    const sent = JSON.stringify(
      apis.requests.filter((r) => r.origin === GITHUB).map((r) => r.body),
    );
    for (const secret of [
      'jane.doe@example.com',
      TOKEN,
      'Cannot read properties',
      'Payment declined',
      '4242',
      'abc123',
    ]) {
      assert.ok(!sent.includes(secret), `${secret} reached GitHub`);
    }
  });

  it('a second run changes nothing', async () => {
    const apis = fakeApis();
    await poll({ config, fetch: apis.fetch, redact });
    const writes = apis.requests.filter((r) => r.method !== 'GET').length;
    const again = await poll({ config, fetch: apis.fetch, redact });
    assert.deepEqual(again.created, []);
    assert.deepEqual(again.reopened, []);
    assert.equal(apis.requests.filter((r) => r.method !== 'GET').length, writes);
  });

  it('reopens nothing closed as not planned, or closed after the last time Sentry saw it', async () => {
    const apis = fakeApis();
    await poll({ config, fetch: apis.fetch, redact });
    assert.equal(apis.issues.find((i) => i.number === 12).state, 'closed');
    assert.equal(apis.issues.find((i) => i.number === 13).state, 'closed');
  });

  it('ignores lookalike issues: by someone else, or pull requests', async () => {
    const apis = fakeApis();
    await poll({ config, fetch: apis.fetch, redact });
    const bodies = apis.issues.filter((i) => i.number >= 100).map((i) => i.body);
    assert.ok(
      bodies.some((b) => b.includes('factory:sentry-id 4008')),
      'WEB-8 gets its own issue',
    );
    assert.ok(
      bodies.some((b) => b.includes('factory:sentry-id 4001')),
      'WEB-1 too, despite PR #15',
    );
  });

  it('only ever sends GET to Sentry, and each token only to its own host', async () => {
    const apis = fakeApis();
    await poll({ config, fetch: apis.fetch, redact });
    const sentry = apis.requests.filter((r) => r.origin === SENTRY);
    assert.equal(sentry.length, 2, 'two pages');
    assert.ok(sentry.every((r) => r.method === 'GET' && r.auth === 'Bearer sentry-read-token'));
    assert.ok(
      apis.requests
        .filter((r) => r.origin === GITHUB)
        .every((r) => r.auth === 'Bearer github-token'),
    );
    assert.equal(sentry[0].path, '/api/0/projects/acme/web/issues/');
  });

  it("doesn't follow a next page to another host", async () => {
    const apis = fakeApis({
      nextLink: () => '<https://evil.example/api/0/issues/?cursor=1>; rel="next"; results="true"',
    });
    await poll({ config, fetch: apis.fetch, redact });
    assert.equal(apis.requests.filter((r) => r.origin === SENTRY).length, 1);
  });

  it('opens at most maxNew issues a run, leaving the rest for the next', async () => {
    const page = Array.from({ length: 12 }, (_, i) => ({
      ...fixture('sentry-issues.json').pages[1][0],
      id: `${5000 + i}`,
      shortId: `WEB-${50 + i}`,
    }));
    const apis = fakeApis({ pages: [page], issues: [] });
    const summary = await poll({ config, fetch: apis.fetch, redact, maxNew: 10 });
    assert.equal(summary.created.length, 10);
    assert.equal(summary.deferred, 2);
    const next = await poll({ config, fetch: apis.fetch, redact, maxNew: 10 });
    assert.equal(next.created.length, 2);
  });

  it('stops, writing nothing, when Sentry refuses the token', async () => {
    const apis = fakeApis({ sentryStatus: 401 });
    await assert.rejects(poll({ config, fetch: apis.fetch, redact }), (err) => {
      assert.ok(err instanceof PollError);
      assert.match(err.message, /Sentry answered 401.*SENTRY_READ_TOKEN/);
      return true;
    });
    assert.equal(apis.requests.filter((r) => r.origin === GITHUB).length, 0);
  });
});

describe('helpers', () => {
  it('scrub masks secrets and emails, drops query strings, and truncates', () => {
    assert.equal(scrub('a@b.co in x?y=1', redact), '[email] in x?[query]');
    assert.equal(scrub('one\ntwo`three`', redact), "one two'three'");
    const long = scrub('x'.repeat(300), redact);
    assert.equal(long.length, 120);
    assert.ok(long.endsWith('…'));
  });

  it('renderIssue falls back to a Sentry link it builds when the permalink looks wrong', () => {
    const { body } = renderIssue(
      { id: '9', shortId: 'WEB-9', permalink: 'https://evil.example/x', level: 'nonsense' },
      config,
      redact,
    );
    assert.match(body, /\(https:\/\/sentry\.io\/organizations\/acme\/issues\/9\/\)/);
    assert.match(body, /`error` level/);
  });

  it('nextPage reads the next link only when it has results and stays on the origin', () => {
    const header =
      '<https://sentry.io/a?cursor=0>; rel="previous"; results="false", <https://sentry.io/a?cursor=2>; rel="next"; results="true"';
    assert.equal(nextPage(header, SENTRY), 'https://sentry.io/a?cursor=2');
    assert.equal(nextPage('<https://sentry.io/a>; rel="next"; results="false"', SENTRY), null);
    assert.equal(nextPage('<https://other.io/a>; rel="next"; results="true"', SENTRY), null);
    assert.equal(nextPage(null, SENTRY), null);
  });

  it('configFrom names what is missing and defaults the rest', () => {
    const { config: c, missing } = configFrom({ GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't' });
    assert.equal(c.sentryUrl, 'https://sentry.io');
    assert.equal(c.environment, 'production');
    assert.deepEqual(missing, [
      'the SENTRY_READ_TOKEN secret',
      'the SENTRY_ORG variable',
      'the SENTRY_PROJECT variable',
    ]);
    assert.ok(
      configFrom({ SENTRY_URL: 'http://sentry.local' }).missing.includes('an https SENTRY_URL'),
    );
    assert.equal(
      configFrom({ SENTRY_URL: 'https://de.sentry.io/' }).config.sentryUrl,
      'https://de.sentry.io',
    );
  });
});

describe('sentry-issues.mjs in a product repo', () => {
  /** @param {Record<string, string>} env @param {boolean} withRedact */
  function runIn(env, withRedact) {
    const dir = mkdtempSync(join(tmpdir(), 'factory-sentry-'));
    try {
      mkdirSync(join(dir, 'scripts'));
      copyFileSync(SCRIPT, join(dir, 'scripts', 'sentry-issues.mjs'));
      if (withRedact) {
        mkdirSync(join(dir, '.factory', 'hooks', 'lib'), { recursive: true });
        copyFileSync(REDACT, join(dir, '.factory', 'hooks', 'lib', 'redact.mjs'));
      }
      return spawnSync(process.execPath, [join(dir, 'scripts', 'sentry-issues.mjs')], {
        encoding: 'utf8',
        cwd: dir,
        env: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', ...env },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('before setup: does nothing and says what it needs', () => {
    const out = runIn({ GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't' }, true);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /^::warning::sentry-issues isn't set up yet.*SENTRY_READ_TOKEN/m);
  });

  it("refuses to run without the guard's redact.mjs", () => {
    const out = runIn(
      {
        SENTRY_READ_TOKEN: 's',
        SENTRY_ORG: 'acme',
        SENTRY_PROJECT: 'web',
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_TOKEN: 't',
      },
      false,
    );
    assert.equal(out.status, 1);
    assert.match(
      out.stdout,
      /^::error::\.factory\/hooks\/lib\/redact\.mjs is missing.*Nothing was written\./m,
    );
  });
});

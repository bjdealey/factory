// @ts-check
// T28: the web template's smoke script (the ship contract's `smoke` step), run against a stub
// server standing in for a deployed product. The server runs in this process, so the script
// runs as an async child.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';

const run = promisify(execFile);
const SMOKE = join(TEMPLATES_DIR, 'web', 'scripts', 'smoke-web.mjs');
const SHA = '0123456789abcdef0123456789abcdef01234567';

/** What the stub serves; tests change it. */
const state = { sha: SHA, status: 'ok', code: 200, title: 'Screen Compiler', switchTo: '' };
/** @type {import('node:http').Server} */
let server;
let base = '';

before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(state.code, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: state.status, sha: state.sha, version: '1.0.0' }));
      if (state.switchTo) {
        // A deploy finishing: the next answer reports the new release.
        state.sha = state.switchTo;
        state.switchTo = '';
      }
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><html><head><title>${state.title}</title></head></html>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`;
});

after(() => server.close());

/** @param {Partial<typeof state>} next */
const serve = (next) =>
  Object.assign(
    state,
    { sha: SHA, status: 'ok', code: 200, title: 'Screen Compiler', switchTo: '' },
    next,
  );

/**
 * @param {string[]} args
 * @returns {Promise<{ code: number, json: any, stdout: string, stderr: string, ms: number }>}
 */
async function smoke(args) {
  const start = Date.now();
  try {
    const { stdout, stderr } = await run(process.execPath, [SMOKE, ...args], { timeout: 30_000 });
    return { code: 0, json: JSON.parse(stdout), stdout, stderr, ms: Date.now() - start };
  } catch (error) {
    const e = /** @type {{ code: number, stdout: string, stderr: string }} */ (error);
    let json = null;
    try {
      json = JSON.parse(e.stdout);
    } catch {
      // Usage errors print no JSON.
    }
    return { code: e.code, json, stdout: e.stdout, stderr: e.stderr, ms: Date.now() - start };
  }
}

const quick = ['--no-e2e', '--title', 'Screen Compiler', '--interval', '0.1'];

describe('smoke-web.mjs', () => {
  it('passes when /healthz reports the SHA and / serves the app, printing only JSON', async () => {
    serve({});
    const r = await smoke([base, SHA, ...quick]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.ok, true);
    assert.deepEqual(
      r.json.checks.map((/** @type {{ name: string }} */ c) => c.name),
      ['healthz', 'home'],
    );
    assert.equal(r.stdout.trim().split('\n').length, 1);
  });

  it('accepts a short SHA', async () => {
    serve({});
    assert.equal((await smoke([base, SHA.slice(0, 7), ...quick])).code, 0);
  });

  it('waits while the old release is still serving', async () => {
    serve({ sha: 'f'.repeat(40), switchTo: SHA });
    const r = await smoke([base, SHA, ...quick, '--timeout', '10']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /waiting for/);
  });

  it('fails on the wrong SHA once the timeout passes, without checking further', async () => {
    serve({ sha: 'f'.repeat(40) });
    const r = await smoke([base, SHA, ...quick, '--timeout', '1']);
    assert.equal(r.code, 1);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.checks.length, 1);
    assert.match(r.json.checks[0].detail, /gave up after 1 s: reports f{40}/);
    assert.ok(r.ms < 10_000, `took ${r.ms} ms`);
  });

  it('fails when /healthz is unhealthy or the server is unreachable', async () => {
    serve({ code: 503 });
    const down = await smoke([base, SHA, ...quick, '--timeout', '0']);
    assert.equal(down.code, 1);
    assert.match(down.json.checks[0].detail, /HTTP 503/);

    serve({ status: 'starting' });
    assert.equal((await smoke([base, SHA, ...quick, '--timeout', '0'])).code, 1);

    const gone = await smoke(['http://127.0.0.1:9', SHA, ...quick, '--timeout', '0']);
    assert.equal(gone.code, 1);
    assert.match(gone.json.checks[0].detail, /fetch failed|ECONNREFUSED/);
  });

  it('fails when / serves something else', async () => {
    serve({ title: 'Default Railway page' });
    const r = await smoke([base, SHA, ...quick]);
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.checks[1], {
      name: 'home',
      ok: false,
      detail: 'title is "Default Railway page", want "Screen Compiler"',
    });
  });

  it('rejects bad arguments with exit 2', async () => {
    for (const args of [
      [],
      [base],
      ['ftp://x', SHA],
      [base, 'a b'],
      [base, SHA, '--timeout', 'x'],
    ]) {
      const r = await smoke(args);
      assert.equal(r.code, 2, JSON.stringify(args));
      assert.match(r.stderr, /usage: node scripts\/smoke-web\.mjs/);
    }
  });

  it('has no placeholders, so it runs the same in the factory repo and in products', () => {
    assert.doesNotMatch(readFileSync(SMOKE, 'utf8'), /\{\{/);
  });
});

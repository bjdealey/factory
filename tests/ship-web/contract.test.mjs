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
import { validate } from '../../plugins/factory/bin/lib/schema.mjs';

const ROOT = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
const schema = JSON.parse(readFileSync(join(ROOT, 'schemas', 'contract.schema.json'), 'utf8'));
const contract = JSON.parse(readFileSync(join(ROOT, 'ship', 'web', 'contract.json'), 'utf8'));
const PREVIEW = join(ROOT, 'bin', 'preview-web.mjs');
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
    assert.ok(contract.preview.run.includes('${CLAUDE_PLUGIN_ROOT}/bin/preview-web.mjs'));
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

  it('exits 4 when the repo has no STAGING_URL yet, and 2 on bad usage', async () => {
    const missing = await preview(['--sha', SHA, '--repo', 'o/p']);
    assert.equal(missing.code, 4);
    assert.match(missing.stderr, /no STAGING_URL variable yet.*\/factory:setup/);
    for (const args of [
      ['--sha', 'HEAD'],
      ['--url', 'ftp://x'],
      ['--repo', 'nope'],
      ['--timeout', '-1'],
      ['--what'],
    ]) {
      assert.equal((await preview(args)).code, 2, JSON.stringify(args));
    }
  });
});

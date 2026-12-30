// @ts-check
// T11: /factory:status. One next action per ledger state, read-only gh calls, and still useful
// when GitHub can't be reached.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { NOW, makeFactoryDir, removeFactoryDirs } from './ledger-helpers.mjs';

after(removeFactoryDirs);

const STATUS = fileURLToPath(new URL('../../plugins/factory/scripts/status.mjs', import.meta.url));
const LEDGERS = fileURLToPath(new URL('../fixtures/ledgers/', import.meta.url));
const GH_STUB = fileURLToPath(new URL('../fixtures/gh/stub.mjs', import.meta.url));
const GH_FIXTURES = fileURLToPath(new URL('../fixtures/gh/', import.meta.url));

/**
 * The documented next step for each fixture: who acts, and the command or link to show.
 * @type {Record<string, { stage: string, who: string, shows: string, from?: string, available?: boolean }>}
 */
const EXPECTED = {
  fresh: { stage: 'define', who: 'claude', shows: '/factory:start --continue', available: true },
  'gate1-pending': { stage: 'gate1', who: 'you', shows: 'https://github.com/octo/demo/pull/3' },
  'mid-build': { stage: 'build', who: 'claude', shows: '/factory:build', available: true },
  'gate2-pending': { stage: 'gate2', who: 'you', shows: 'https://github.com/octo/demo/pull/41' },
  released: { stage: 'released', who: 'nobody', shows: 'Released v0.1.0' },
  blocked: { stage: 'blocked', who: 'you', shows: 'https://github.com/octo/demo/issues/7' },
};

/**
 * A product folder holding `ledger` (a fixture name, or a ledger object) as its ledger.
 * @param {string | object} ledger
 */
function project(ledger) {
  const dir = makeFactoryDir();
  mkdirSync(join(dir, '.factory'));
  const target = join(dir, '.factory', 'ledger.json');
  if (typeof ledger === 'string') copyFileSync(join(LEDGERS, `${ledger}.json`), target);
  else writeFileSync(target, JSON.stringify(ledger));
  return dir;
}

/**
 * @param {string} dir
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
function status(dir, args, env = {}) {
  const result = spawnSync(process.execPath, [STATUS, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      FACTORY_DIR: join(dir, '.factory'),
      FACTORY_NOW: NOW,
      FACTORY_GH_BIN: GH_STUB,
      FACTORY_GH_FIXTURES: join(GH_FIXTURES, 'mid-build'),
      ...env,
    },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('status', () => {
  for (const [state, expected] of Object.entries(EXPECTED)) {
    test(`"${state}": the stage, both gates and exactly one next action`, () => {
      const dir = project(state);
      const text = status(dir, ['--offline']);
      assert.equal(text.code, 0, text.stderr);
      assert.match(text.stdout, new RegExp(`stage: ${expected.stage}\\n`));
      assert.match(text.stdout, /^Gate 1, spec: /m);
      assert.match(text.stdout, /^Gate 2, release: /m);
      assert.equal(text.stdout.match(/^Next \(/gm)?.length, 1);
      assert.ok(text.stdout.includes(expected.shows), text.stdout);

      const json = JSON.parse(status(dir, ['--json', '--offline']).stdout);
      assert.equal(json.stage, expected.stage);
      assert.equal(json.next.who, expected.who);
      assert.equal(json.next.availableFrom, expected.from ?? null);
      assert.equal(json.next.available, expected.available ?? (expected.from ? false : null));
      if (state !== 'blocked') assert.equal(json.retry, null);
    });
  }

  test('"operate": released and recorded, so nobody needs to do anything', () => {
    const ledger = JSON.parse(readFileSync(join(LEDGERS, 'released.json'), 'utf8'));
    const json = JSON.parse(
      status(project({ ...ledger, stage: 'operate' }), ['--json', '--offline']).stdout,
    );
    assert.equal(json.stage, 'operate');
    assert.equal(json.next.who, 'nobody');
    assert.match(json.next.text, /^Released v0\.1\.0\./);
  });

  test('while blocked, names the command resume retries once the cause is fixed', () => {
    const blocked = JSON.parse(status(project('blocked'), ['--json', '--offline']).stdout);
    assert.equal(blocked.stage, 'blocked');
    assert.deepEqual(blocked.retry, {
      command: '/factory:build',
      skill: 'factory:build',
      args: '',
      available: true,
      availableFrom: null,
    });
  });

  test('says that a block is over once a release has been published since', () => {
    const base = JSON.parse(readFileSync(join(LEDGERS, 'blocked.json'), 'utf8'));
    const releases = JSON.parse(
      readFileSync(join(GH_FIXTURES, 'released', 'releases.json'), 'utf8'),
    );
    const [{ publishedAt }] = releases;
    const env = { FACTORY_GH_FIXTURES: join(GH_FIXTURES, 'released') };
    const next = (/** @type {number} */ after, resumeStage = 'gate2', args = ['--json']) => {
      const since = new Date(Date.parse(publishedAt) + after).toISOString();
      const dir = project({ ...base, blocked: { ...base.blocked, resumeStage, since } });
      return JSON.parse(status(dir, args, env).stdout).next;
    };
    assert.match(next(-1000).text, /published since, so this block is over\. Run \/factory:resume/);
    assert.match(next(1000).text, /^Blocked: /);
    // Another block isn't about a release: a hotfix can go out during the next cycle.
    for (const stage of ['build', 'verify', 'operate'])
      assert.match(next(-1000, stage).text, /^Blocked: /);
    assert.match(next(-1000, 'gate2', ['--json', '--offline']).text, /^Blocked: /);
  });

  test('lists open factory:* PRs and issues only, with read-only gh calls', () => {
    const dir = project('mid-build');
    const log = join(dir, 'gh.log');
    const result = status(dir, [], { FACTORY_GH_LOG: log });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /0 open PR\(s\) and 3 open issue\(s\) labelled factory:\*/);
    assert.match(
      result.stdout,
      /issue #7 Deploy previews to Railway staging \[factory:task, factory:blocked\]/,
    );
    assert.doesNotMatch(result.stdout, /#30|#16/);
    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      calls.map((args) => args.slice(0, 4).join(' ')),
      ['pr list --state open', 'issue list --state open'],
    );
  });

  test('when GitHub is unreachable, says so and still shows the ledger', () => {
    const dir = project('gate2-pending');
    const result = status(dir, [], { FACTORY_GH_OFFLINE: '1' });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /couldn't check, so this shows the ledger only/);
    assert.match(result.stdout, /pull\/41/);
    const json = JSON.parse(status(dir, ['--json'], { FACTORY_GH_OFFLINE: '1' }).stdout);
    assert.equal(json.github.unavailable, true);
  });

  test('shows the last 3 runs, newest first, and agent calls from the last 7 days', () => {
    const base = JSON.parse(readFileSync(join(LEDGERS, 'mid-build.json'), 'utf8'));
    const run = (
      /** @type {number} */ n,
      /** @type {string} */ day,
      /** @type {number} */ calls,
    ) => ({
      id: `build-${n}`,
      workflow: 'build',
      startedAt: `2026-12-${day}T09:00:00.000Z`,
      endedAt: `2026-12-${day}T10:00:00.000Z`,
      status: 'ok',
      agentCalls: calls,
      note: '',
    });
    const dir = project({
      ...base,
      runs: [run(1, '01', 500), run(2, '10', 40), run(3, '14', 30), run(4, '16', 20)],
    });
    const json = JSON.parse(status(dir, ['--json', '--offline']).stdout);
    assert.deepEqual(
      json.lastRuns.map((/** @type {{ id: string }} */ r) => r.id),
      ['build-4', 'build-3', 'build-2'],
    );
    assert.equal(json.agentCallsLast7Days, 40 + 30 + 20);
    assert.match(status(dir, ['--offline']).stdout, /^Last runs: +build-4 ok, 20 agent calls/m);
  });

  test('without a usable ledger, exits 1 and points at /factory:resume', () => {
    const empty = makeFactoryDir();
    const missing = status(empty, []);
    assert.equal(missing.code, 1);
    assert.match(missing.stdout, /No factory ledger here.*\/factory:resume/);
    assert.match(JSON.parse(status(empty, ['--json']).stdout).error, /\/factory:resume/);

    const invalid = project({ schemaVersion: 1, product: 'demo' });
    const result = status(invalid, ['--offline']);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /doesn't match the ledger schema/);
  });
});

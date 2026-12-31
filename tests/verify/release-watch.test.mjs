// @ts-check
// T45: after Gate 2, release-watch.mjs records the merge, waits for release.yml (read-only) and
// records the outcome: released → stage operate; rolled back or failed → blocked with its issue.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { outcomeOf } from '../../plugins/factory/scripts/release-watch.mjs';

const BIN = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
const STUB = fileURLToPath(new URL('../build/gh-stub.mjs', import.meta.url));
const MERGED = '2026-12-16T12:00:00Z';
const SHA = 'feedface00000000000000000000000000000000';

/** @param {Record<string, any>} [extra] */
const run = (extra = {}) => ({
  databaseId: 77,
  headSha: SHA,
  status: 'completed',
  conclusion: 'success',
  url: 'https://github.com/o/r/actions/runs/77',
  ...extra,
});
const rollbackIssue = {
  number: 60,
  title: 'Rolled back v0.2.0 → v0.1.0',
  body: '<!-- factory:release-rollback v0.2.0 -->\nProduction is back on v0.1.0.',
  createdAt: '2026-12-16T12:20:00Z',
};

describe('outcomeOf', () => {
  it('a successful run with a new GitHub Release is released', () => {
    const releases = [
      { tagName: 'v0.1.0', isDraft: false, publishedAt: '2026-12-01T10:00:00Z' },
      { tagName: 'v0.2.0', isDraft: false, publishedAt: '2026-12-16T12:15:00Z' },
    ];
    const out = outcomeOf(run(), releases, [], MERGED);
    assert.deepEqual([out.outcome, out.tag, out.issue], ['released', 'v0.2.0', null]);
  });

  it("says that an app's release is with the stores, not live", () => {
    const releases = [{ tagName: 'v0.2.0', isDraft: false, publishedAt: '2026-12-16T12:15:00Z' }];
    const out = outcomeOf(run(), releases, [], MERGED, 'mobile');
    assert.equal(out.outcome, 'released');
    assert.match(out.detail, /with the stores for your testers, not public/);
    assert.doesNotMatch(out.detail, /live/);
  });

  it("says that an extension's release is on GitHub, and nothing of a deploy or a store", () => {
    const releases = [{ tagName: 'v0.2.0', isDraft: false, publishedAt: '2026-12-16T12:15:00Z' }];
    const out = outcomeOf(run(), releases, [], MERGED, 'extension');
    assert.equal(out.outcome, 'released');
    assert.match(out.detail, /^v0\.2\.0 is published on GitHub, to install or update by hand/);
    assert.doesNotMatch(out.detail, /live|production|tester|store/);
  });

  it('a successful run with no new release is a failure to look at', () => {
    const old = [{ tagName: 'v0.1.0', isDraft: false, publishedAt: '2026-12-01T10:00:00Z' }];
    assert.equal(outcomeOf(run(), old, [], MERGED).outcome, 'failed');
  });

  it('a failed run is rolled back or failed, by the issue release.yml opened', () => {
    const rolled = outcomeOf(run({ conclusion: 'failure' }), [], [rollbackIssue], MERGED);
    assert.deepEqual([rolled.outcome, rolled.tag, rolled.issue], ['rolled-back', 'v0.2.0', 60]);
    const first = {
      ...rollbackIssue,
      number: 61,
      title: 'Release v0.1.0 failed its smoke check, with no earlier release to roll back to',
    };
    assert.equal(outcomeOf(run({ conclusion: 'failure' }), [], [first], MERGED).outcome, 'failed');
    const old = { ...rollbackIssue, createdAt: '2026-12-01T00:00:00Z' };
    const none = outcomeOf(run({ conclusion: 'failure' }), [], [old], MERGED);
    assert.deepEqual([none.outcome, none.issue], ['failed', null]);
    assert.match(none.detail, /without opening an issue/);
  });
});

describe('release-watch.mjs', () => {
  /** @type {string} */
  let dir;
  /** @param {Record<string, any>} gh */
  const seed = (gh) =>
    writeFileSync(
      join(dir, 'state.json'),
      JSON.stringify({
        issues: [],
        prs: [{ number: 41, state: 'MERGED', mergeCommit: { oid: SHA }, mergedAt: MERGED }],
        releases: [],
        runs: [],
        ...gh,
      }),
    );
  /** @param {string} script @param {string[]} args */
  const node = (script, args) =>
    spawnSync(process.execPath, [join(BIN, script), ...args], {
      encoding: 'utf8',
      cwd: dir,
      env: {
        ...process.env,
        FACTORY_GH_BIN: STUB,
        GH_STUB_DIR: dir,
        FACTORY_DIR: join(dir, 'factory'),
        FACTORY_NOW: '2026-12-16T12:30:00Z',
      },
    });
  const ledger = () => JSON.parse(readFileSync(join(dir, 'factory', 'ledger.json'), 'utf8'));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'factory-release-watch-'));
    mkdirSync(join(dir, 'factory'));
    const init = node('ledger.mjs', [
      'init',
      '--product',
      'demo',
      '--repo',
      'o/r',
      '--platforms',
      'web',
    ]);
    assert.equal(init.status, 0, init.stderr);
    assert.equal(node('ledger.mjs', ['gate', 'gate2', 'pending', '--pr', '41']).status, 0);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('released: records gate 2 and the release, and moves to operate', () => {
    seed({
      runs: [{ workflow: 'release.yml', ...run() }],
      releases: [{ tagName: 'v0.1.0', isDraft: false, publishedAt: '2026-12-16T12:15:00Z' }],
    });
    const out = node('release-watch.mjs', ['41', '--interval', '0']);
    assert.equal(out.status, 0, out.stderr + out.stdout);
    const json = JSON.parse(out.stdout);
    assert.deepEqual([json.outcome, json.tag, json.warnings], ['released', 'v0.1.0', []]);
    const l = ledger();
    assert.equal(l.gates.gate2.state, 'passed');
    assert.deepEqual(l.release, { version: '0.1.0', tag: 'v0.1.0' });
    assert.equal(l.stage, 'operate');
  });

  it('a mobile release: reads what the product is, waits longer than for a site, and finds it later', () => {
    writeFileSync(
      join(dir, 'factory', 'ledger.json'),
      JSON.stringify({ ...ledger(), platforms: ['mobile'] }),
    );
    const going = { workflow: 'release.yml', ...run({ status: 'in_progress', conclusion: '' }) };
    seed({ runs: [going] });
    const early = node('release-watch.mjs', ['41', '--interval', '0', '--timeout', '0']);
    assert.equal(early.status, 8, early.stderr);
    assert.match(JSON.parse(early.stdout).detail, /still in_progress/);
    seed({
      runs: [{ workflow: 'release.yml', ...run() }],
      releases: [{ tagName: 'v0.1.0', isDraft: false, publishedAt: '2026-12-16T17:15:00Z' }],
    });
    const later = node('release-watch.mjs', ['41', '--interval', '0']);
    assert.equal(later.status, 0, later.stderr);
    assert.match(JSON.parse(later.stdout).detail, /with the stores for your testers/);
    assert.equal(ledger().stage, 'operate');
    const source = readFileSync(join(BIN, 'release-watch.mjs'), 'utf8');
    assert.match(source, /number\(values\.timeout, platform === 'mobile' \? 110 : 45\)/);
  });

  it('rolled back: blocks the stage with the rollback issue for Operate', () => {
    seed({
      runs: [{ workflow: 'release.yml', ...run({ conclusion: 'failure' }) }],
      issues: [{ ...rollbackIssue, state: 'open', labels: ['bug'] }],
    });
    const out = node('release-watch.mjs', ['41', '--interval', '0']);
    assert.equal(out.status, 1, out.stderr);
    assert.equal(JSON.parse(out.stdout).outcome, 'rolled-back');
    const l = ledger();
    assert.equal(l.stage, 'blocked');
    assert.equal(l.blocked.issue, 60);
    assert.match(l.blocked.reason, /^Rolled back v0\.2\.0 → v0\.1\.0/);
    assert.equal(l.blocked.resumeStage, 'gate2');
  });

  it('only watches: it ignores runs for other commits and never starts one', () => {
    // The newest is a rollback, which is started by hand on the same commit.
    const byHand = { workflow: 'release.yml', ...run({ event: 'workflow_dispatch' }) };
    seed({ runs: [byHand, { workflow: 'release.yml', ...run({ headSha: 'other' }) }] });
    const out = node('release-watch.mjs', ['41', '--interval', '0', '--timeout', '0']);
    assert.equal(out.status, 8);
    assert.equal(JSON.parse(out.stdout).outcome, 'timeout');
    assert.deepEqual([ledger().stage, ledger().gates.gate2.state], ['gate2', 'passed']);
    const calls = readFileSync(join(dir, 'calls.log'), 'utf8');
    assert.ok(!/"workflow","run"|"run","rerun"|"run","cancel"/.test(calls), calls);
  });

  it('refuses a PR that is not merged, and bad usage', () => {
    seed({ prs: [{ number: 41, state: 'OPEN' }] });
    assert.equal(node('release-watch.mjs', ['41']).status, 2);
    assert.equal(node('release-watch.mjs', []).status, 2);
    assert.equal(node('release-watch.mjs', ['41', '--timeout', 'soon']).status, 2);
  });
});

describe('ledger release', () => {
  it('records the tag and version, and moves to operate unless blocked', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-ledger-release-'));
    try {
      const env = { ...process.env, FACTORY_DIR: join(dir, 'factory') };
      /** @param {string[]} args */
      const ledgerCli = (args) =>
        spawnSync(process.execPath, [join(BIN, 'ledger.mjs'), ...args], {
          encoding: 'utf8',
          env,
          cwd: dir,
        });
      mkdirSync(join(dir, 'factory'));
      assert.equal(
        ledgerCli(['init', '--product', 'demo', '--repo', 'o/r', '--platforms', 'web']).status,
        0,
      );
      assert.notEqual(ledgerCli(['release', '0.1.0']).status, 0, 'needs a v tag');
      assert.equal(ledgerCli(['gate', 'gate2', 'passed', '--pr', '41']).status, 0);
      const ok = ledgerCli(['release', 'v0.1.0']);
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /released v0\.1\.0; stage: operate/);
      assert.equal(ledgerCli(['block', 'something broke']).status, 0);
      assert.equal(ledgerCli(['release', 'v0.1.1']).status, 0);
      const l = JSON.parse(readFileSync(join(dir, 'factory', 'ledger.json'), 'utf8'));
      assert.deepEqual(
        [l.stage, l.blocked.resumeStage, l.release.tag],
        ['blocked', 'operate', 'v0.1.1'],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

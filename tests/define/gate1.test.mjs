// @ts-check
// T35: after gate 1, gate1-passed checks the merge on GitHub, then readies the issues.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(
  new URL('../../plugins/factory/scripts/gate1-passed.mjs', import.meta.url),
);
const STUB = fileURLToPath(new URL('gh-stub.mjs', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../fixtures/ledgers/gate1-pending.json', import.meta.url));

const SHA = 'c'.repeat(40);

describe('gate1-passed.mjs', () => {
  /** @type {string[]} */
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /**
   * @param {string} prState
   * @param {{ fixture?: string | null, approval?: unknown, files?: object[], api?: object, released?: boolean }} [options]
   *   approval: what the spec PR's approval file holds, as JSON or as text
   */
  function setup(prState, { fixture = FIXTURE, approval, files, api = {}, released } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'factory-gate1-'));
    dirs.push(root);
    mkdirSync(join(root, '.factory'));
    if (fixture) copyFileSync(fixture, join(root, '.factory', 'ledger.json'));
    const issue = (
      /** @type {number} */ number,
      /** @type {string[]} */ labels,
      state = 'open',
    ) => ({
      number,
      url: `https://github.com/octo/demo/issues/${number}`,
      body: '',
      labels,
      state,
    });
    writeFileSync(
      join(root, 'issues.json'),
      JSON.stringify([
        issue(4, ['factory:task', 'factory:planned', 'risk:low']),
        issue(5, ['factory:task', 'factory:planned', 'risk:high']),
        issue(6, ['factory:task', 'factory:planned']),
        issue(7, ['factory:task', 'factory:ready']),
        issue(8, ['factory:task', 'factory:planned'], 'closed'),
        issue(9, ['bug']),
      ]),
    );
    writeFileSync(
      join(root, 'pr-sequence.json'),
      JSON.stringify([
        {
          ...{ state: prState, baseRefName: 'main', url: 'https://github.com/octo/demo/pull/3' },
          mergeCommit: prState === 'MERGED' ? { oid: SHA } : null,
        },
      ]),
    );
    const text = typeof approval === 'string' ? approval : JSON.stringify(approval);
    const added = { filename: 'spec/cycles/due-dates/approval.json', status: 'added' };
    writeFileSync(
      join(root, 'api.json'),
      JSON.stringify({
        'repos/octo/demo/pulls/3/files?per_page=100&page=1': files ?? [
          { filename: 'spec/SPEC.md', status: 'modified' },
          ...(approval === undefined ? [] : [added]),
        ],
        ...(approval === undefined
          ? {}
          : {
              [`repos/octo/demo/contents/spec/cycles/due-dates/approval.json?ref=${SHA}`]: {
                content: Buffer.from(text).toString('base64'),
              },
            }),
        ...api,
      }),
    );
    const releases = released ? [{ isDraft: true }, { isDraft: false }] : [{ isDraft: true }];
    writeFileSync(join(root, 'releases.json'), JSON.stringify(releases));
    const run = () =>
      spawnSync(process.execPath, [BIN], {
        cwd: root,
        env: {
          ...process.env,
          FACTORY_GH_BIN: STUB,
          GH_STUB_DIR: root,
          FACTORY_DIR: join(root, '.factory'),
          FACTORY_NOW: '2026-12-16T12:00:00.000Z',
        },
        encoding: 'utf8',
      });
    const labels = () =>
      JSON.parse(readFileSync(join(root, 'issues.json'), 'utf8')).map((/** @type {any} */ i) => [
        i.number,
        i.labels.filter((/** @type {string} */ l) => l.startsWith('factory:')).join(' '),
      ]);
    const ledger = () => JSON.parse(readFileSync(join(root, '.factory', 'ledger.json'), 'utf8'));
    return { run, labels, ledger };
  }

  it('without an approval file, readies every planned issue of a product never released', () => {
    const t = setup('MERGED');
    const result = t.run();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, pr: 3, ready: [4, 5, 6] });
    assert.deepEqual(t.labels(), [
      [4, 'factory:task factory:ready'],
      [5, 'factory:task factory:ready'],
      [6, 'factory:task factory:ready'],
      [7, 'factory:task factory:ready'],
      [8, 'factory:task factory:planned'],
      [9, ''],
    ]);
    const ledger = t.ledger();
    assert.equal(ledger.stage, 'build');
    assert.equal(ledger.gates.gate1.state, 'passed');
    assert.deepEqual(
      ledger.issues.map((/** @type {any} */ i) => i.state),
      ['ready', 'ready', 'ready'],
    );

    const again = t.run();
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.deepEqual(JSON.parse(again.stdout).ready, []);
    assert.equal(t.ledger().stage, 'build');
  });

  it('readies only the approved issues, and leaves parked and ready ones alone', () => {
    const approval = { cycle: 'due-dates', issues: [5, 6, 8], buildBudget: 40 };
    for (const released of [false, true]) {
      const t = setup('MERGED', { approval, released });
      const before = t.labels();
      const result = t.run();
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(JSON.parse(result.stdout).ready, [5, 6]);
      const ready = (/** @type {number} */ n) =>
        n === 5 || n === 6 ? 'factory:task factory:ready' : null;
      const after = before.map((/** @type {[number, string]} */ [n, l]) => [n, ready(n) ?? l]);
      assert.deepEqual(t.labels(), after);
      assert.equal(t.ledger().stage, 'build');
      assert.deepEqual(JSON.parse(t.run().stdout).ready, []);
      assert.deepEqual(t.labels(), after);
    }
  });

  it('names the approved issues Build will not take', () => {
    // 8 is closed, 7 is ready already, 9 isn't a task and 99 doesn't exist.
    const approval = { cycle: 'due-dates', issues: [5, 7, 8, 9, 99], buildBudget: 40 };
    const { ready, notReady } = JSON.parse(setup('MERGED', { approval }).run().stdout);
    assert.deepEqual(ready, [5]);
    assert.deepEqual(
      notReady.map((/** @type {any} */ i) => i.number),
      [9, 99],
    );
  });

  it('changes nothing when a released product’s spec PR has no approval file', () => {
    const t = setup('MERGED', { released: true });
    const before = t.labels();
    const result = t.run();
    assert.equal(result.status, 1);
    assert.match(JSON.parse(result.stdout).error, /Run \/factory:start --continue/);
    assert.equal(JSON.parse(result.stdout).noApproval, true);
    assert.deepEqual(t.labels(), before);
    assert.equal(t.ledger().stage, 'gate1');
  });

  it('changes nothing when the approval file can’t be used or read', () => {
    const good = { cycle: 'due-dates', issues: [5], buildBudget: 40 };
    const file = (/** @type {string} */ slug) => ({
      ...{ filename: `spec/cycles/${slug}/approval.json`, status: 'added' },
    });
    for (const [options, status, error] of /** @type {const} */ ([
      [{ approval: '{' }, 1, /isn't JSON/],
      [{ approval: null }, 1, /cycle must be/],
      [{ approval: { ...good, cycle: 'v1' } }, 1, /cycle must be "due-dates"/],
      [{ approval: { ...good, issues: [] } }, 1, /list of issue numbers/],
      [{ approval: { ...good, issues: ['5'] } }, 1, /list of issue numbers/],
      [{ approval: { ...good, issues: [5, 5] } }, 1, /twice/],
      [{ approval: { ...good, buildBudget: 0 } }, 1, /whole number/],
      [{ approval: { ...good, buildBudget: undefined } }, 1, /whole number/],
      [{ approval: good, files: [file('v1'), file('due-dates')] }, 1, /only one counts/],
      [{ files: [file('due-dates')] }, 4, /404/],
      [{ files: [{ ...file('v1'), status: 'removed' }] }, 1, /adds no approval file/],
      [{ files: [file('v1/x')] }, 1, /adds no approval file/],
      // The product has cycles, and this PR isn't one of them.
      [
        { api: { [`repos/octo/demo/contents/spec/cycles?ref=${SHA}`]: [{ name: 'v1' }] } },
        ...[1, /adds no approval file/],
      ],
    ])) {
      const t = setup('MERGED', /** @type {any} */ (options));
      const before = t.labels();
      const result = t.run();
      assert.equal(result.status, status, result.stdout);
      const missing = String(error).includes('adds no approval');
      assert.equal(JSON.parse(result.stdout).noApproval, missing || undefined);
      assert.match(JSON.parse(result.stdout).error, error);
      assert.deepEqual(t.labels(), before);
      assert.equal(t.ledger().stage, 'gate1');
    }
  });

  it('finds the approval file on a later page of the PR’s files', () => {
    const other = (/** @type {number} */ n) => ({ filename: `docs/${n}.md`, status: 'added' });
    const next = 'repos/octo/demo/pulls/3/files?per_page=100&page=2';
    const t = setup('MERGED', {
      approval: { cycle: 'due-dates', issues: [5], buildBudget: 40 },
      files: Array.from({ length: 100 }, (_, n) => other(n)),
      api: { [next]: [{ filename: 'spec/cycles/due-dates/approval.json', status: 'added' }] },
    });
    assert.deepEqual(JSON.parse(t.run().stdout).ready, [5]);
  });

  it('changes nothing while the spec PR is open', () => {
    const t = setup('OPEN');
    const result = t.run();
    assert.equal(result.status, 1);
    assert.match(JSON.parse(result.stdout).error, /#3 is open, not merged/);
    assert.equal(t.labels()[0]?.[1], 'factory:task factory:planned');
    assert.equal(t.ledger().stage, 'gate1');
  });

  it('needs a spec PR in the ledger', () => {
    const t = setup('MERGED', { fixture: null });
    const result = t.run();
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stdout).ok, false);
  });
});

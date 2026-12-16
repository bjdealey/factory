// @ts-check
// T35: after gate 1, gate1-passed checks the merge on GitHub, then readies the issues.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../../plugins/factory/bin/gate1-passed.mjs', import.meta.url));
const STUB = fileURLToPath(new URL('gh-stub.mjs', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../fixtures/ledgers/gate1-pending.json', import.meta.url));

describe('gate1-passed.mjs', () => {
  /** @type {string[]} */
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** @param {string} prState @param {{ fixture?: string | null }} [options] */
  function setup(prState, { fixture = FIXTURE } = {}) {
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
        issue(9, ['bug']),
      ]),
    );
    writeFileSync(
      join(root, 'pr-sequence.json'),
      JSON.stringify([{ state: prState, mergedAt: null }]),
    );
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

  it('readies the planned issues and passes gate 1 once the spec PR is merged', () => {
    const t = setup('MERGED');
    const result = t.run();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, pr: 3, ready: [4, 5, 6] });
    assert.deepEqual(t.labels(), [
      [4, 'factory:task factory:ready'],
      [5, 'factory:task factory:ready'],
      [6, 'factory:task factory:ready'],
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

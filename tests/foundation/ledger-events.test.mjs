// @ts-check
// T08: issue, run-start, run-end, block and unblock, the journal, and concurrent writers.
import assert from 'node:assert/strict';
import { utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import {
  initLedger,
  ledger,
  ledgerAsync,
  makeFactoryDir,
  readJournal,
  readLedgerFile,
  removeFactoryDirs,
  strayFiles,
} from './ledger-helpers.mjs';

after(removeFactoryDirs);

describe('ledger issue', () => {
  test('adds issues in number order and updates them in place', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    assert.equal(ledger(dir, ['issue', '7', 'ready', '--pr', '12']).code, 0);
    assert.equal(ledger(dir, ['issue', '3', 'planned']).code, 0);
    assert.equal(ledger(dir, ['issue', '7', 'in-progress', '--attempt']).code, 0);
    assert.equal(ledger(dir, ['issue', '7', 'in-progress', '--attempt']).code, 0);
    assert.deepEqual(readLedgerFile(dir).issues, [
      { number: 3, state: 'planned', pr: null, attempts: 0 },
      { number: 7, state: 'in-progress', pr: 12, attempts: 2 },
    ]);
  });

  test('rejects a bad state (exit 3) and a bad issue number (exit 1)', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    assert.equal(ledger(dir, ['issue', '7', 'finished']).code, 3);
    assert.equal(ledger(dir, ['issue', '0', 'ready']).code, 1);
    assert.equal(ledger(dir, ['issue', 'seven', 'ready']).code, 1);
    assert.deepEqual(readLedgerFile(dir).issues, []);
  });
});

// Build's own runs are in build-runs.test.mjs, as they're recorded on GitHub too.
describe('ledger runs', () => {
  test('run-start prints numbered ids per workflow; run-end records the outcome', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    assert.equal(ledger(dir, ['run-start', 'triage']).stdout, 'triage-1');
    assert.equal(ledger(dir, ['run-start', 'verify']).stdout, 'verify-1');
    const end = ledger(dir, [
      'run-end',
      'triage-1',
      'ok',
      '--agent-calls',
      '84',
      '--note',
      'all green',
    ]);
    assert.equal(end.code, 0, end.stderr);
    const run = readLedgerFile(dir).runs.find(
      (/** @type {{ id: string }} */ r) => r.id === 'triage-1',
    );
    assert.equal(run.status, 'ok');
    assert.equal(run.agentCalls, 84);
    assert.equal(run.note, 'all green');
    assert.notEqual(run.endedAt, null);
    assert.equal(ledger(dir, ['run-start', 'triage']).stdout, 'triage-2');
  });

  test('run-start closes an earlier run of the same workflow that never ended (CP6)', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    ledger(dir, ['run-start', 'triage']);
    ledger(dir, ['run-start', 'verify']);
    assert.equal(ledger(dir, ['run-start', 'triage']).stdout, 'triage-2');
    const runs = readLedgerFile(dir).runs;
    const byId = (/** @type {string} */ id) =>
      runs.find((/** @type {{ id: string }} */ r) => r.id === id);
    assert.equal(byId('triage-1').status, 'interrupted');
    assert.equal(byId('triage-1').note, 'no end was recorded: triage-2 started after it');
    assert.notEqual(byId('triage-1').endedAt, null);
    assert.equal(byId('verify-1').status, 'running', 'another workflow is left alone');
    assert.equal(byId('triage-2').status, 'running');
    const late = ledger(dir, ['run-end', 'triage-1', 'ok', '--agent-calls', '3']);
    assert.equal(late.code, 1);
    assert.match(late.stderr, /already ended \(interrupted\)/);
  });

  test('run-end refuses unknown runs, runs already ended, and "running" as an outcome', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    ledger(dir, ['run-start', 'triage']);
    assert.equal(ledger(dir, ['run-end', 'triage-9', 'ok', '--agent-calls', '1']).code, 1);
    assert.equal(ledger(dir, ['run-end', 'triage-1', 'running', '--agent-calls', '1']).code, 1);
    assert.equal(ledger(dir, ['run-end', 'triage-1', 'failed', '--agent-calls', '0']).code, 0);
    const again = ledger(dir, ['run-end', 'triage-1', 'ok', '--agent-calls', '3']);
    assert.equal(again.code, 1);
    assert.match(again.stderr, /already ended/);
  });

  test('keeps only the latest 100 runs', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const data = readLedgerFile(dir);
    data.runs = Array.from({ length: 100 }, (_, i) => ({
      id: `triage-${i + 1}`,
      workflow: 'triage',
      startedAt: data.updatedAt,
      endedAt: data.updatedAt,
      status: 'ok',
      agentCalls: 1,
      note: '',
    }));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(data));
    assert.equal(ledger(dir, ['run-start', 'triage']).stdout, 'triage-101');
    const runs = readLedgerFile(dir).runs;
    assert.equal(runs.length, 100);
    assert.equal(runs[0].id, 'triage-2');
  });
});

describe('ledger block and unblock', () => {
  test('round-trips to the stage held before blocking', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    ledger(dir, ['set-stage', 'verify']);
    assert.equal(
      ledger(dir, ['block', 'Railway token for staging is missing', '--issue', '9']).code,
      0,
    );
    let data = readLedgerFile(dir);
    assert.equal(data.stage, 'blocked');
    assert.equal(data.blocked.reason, 'Railway token for staging is missing');
    assert.equal(data.blocked.issue, 9);
    assert.equal(data.blocked.resumeStage, 'verify');

    const unblocked = ledger(dir, ['unblock']);
    assert.equal(unblocked.code, 0);
    assert.match(unblocked.stdout, /stage: verify/);
    data = readLedgerFile(dir);
    assert.equal(data.stage, 'verify');
    assert.equal(data.blocked, null);
  });

  test('while blocked, set-stage is refused but gate results still land', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    ledger(dir, ['gate', 'gate1', 'pending', '--pr', '3']);
    ledger(dir, ['block', 'waiting on a decision']);
    const refused = ledger(dir, ['set-stage', 'build']);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /unblock/);
    assert.equal(ledger(dir, ['gate', 'gate1', 'passed', '--pr', '3']).code, 0);
    assert.equal(readLedgerFile(dir).stage, 'blocked');
    ledger(dir, ['unblock']);
    assert.equal(readLedgerFile(dir).stage, 'build');
  });

  test('blocking twice updates the reason; unblocking when not blocked is a no-op', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    ledger(dir, ['block', 'first']);
    ledger(dir, ['block', 'second']);
    const data = readLedgerFile(dir);
    assert.equal(data.blocked.reason, 'second');
    assert.equal(data.blocked.resumeStage, 'define');
    ledger(dir, ['unblock']);
    const noop = ledger(dir, ['unblock']);
    assert.equal(noop.code, 0);
    assert.match(noop.stdout, /not blocked/);
    assert.equal(ledger(dir, ['block', '   ']).code, 1);
  });
});

describe('journal', () => {
  test('every change appends one line; no-ops and rejected writes append none', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    ledger(dir, ['issue', '1', 'ready']);
    ledger(dir, ['run-start', 'verify']);
    ledger(dir, ['unblock']); // no-op
    ledger(dir, ['issue', '1', 'nonsense']); // rejected
    ledger(dir, ['block', 'x']);
    assert.deepEqual(
      readJournal(dir).map((line) => line.op),
      ['init', 'issue', 'run-start', 'block'],
    );
  });
});

describe('concurrency', () => {
  test('20 parallel issue writes leave a valid file containing all 20 updates', async () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => ledgerAsync(dir, ['issue', String(i + 1), 'ready'])),
    );
    for (const result of results) assert.equal(result.code, 0, result.stderr);
    assert.equal(ledger(dir, ['validate']).code, 0);
    const numbers = readLedgerFile(dir).issues.map(
      (/** @type {{ number: number }} */ i) => i.number,
    );
    assert.deepEqual(
      numbers,
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    assert.equal(readJournal(dir).length, 21);
    assert.deepEqual(strayFiles(dir), []);
  });

  test('a lock left by a process that no longer exists is cleared', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    writeFileSync(join(dir, 'ledger.lock'), JSON.stringify({ pid: 99_999_999, at: 'x' }));
    assert.equal(ledger(dir, ['issue', '1', 'ready']).code, 0);
    assert.deepEqual(strayFiles(dir), []);
  });

  test('a lock older than 30 seconds is cleared even if its process looks alive', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const lock = join(dir, 'ledger.lock');
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: 'x' }));
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    assert.equal(ledger(dir, ['issue', '1', 'ready']).code, 0);
  });

  test('a lock held by a live process makes the command wait, then exit 5', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    writeFileSync(join(dir, 'ledger.lock'), JSON.stringify({ pid: process.pid, at: 'x' }));
    const result = ledger(dir, ['issue', '1', 'ready'], { FACTORY_LOCK_TIMEOUT_MS: '300' });
    assert.equal(result.code, 5);
    assert.match(result.stderr, /busy/);
    assert.deepEqual(readLedgerFile(dir).issues, []);
  });
});

// @ts-check
// T07: the ledger schema, atomic writes, and the get, set-stage, gate and validate commands.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { resolveFactoryDir } from '../../plugins/factory/scripts/lib/paths.mjs';
import {
  NOW,
  initLedger,
  ledger,
  makeFactoryDir,
  readJournal,
  readLedgerFile,
  removeFactoryDirs,
  strayFiles,
} from './ledger-helpers.mjs';

after(removeFactoryDirs);

describe('ledger init', () => {
  test('creates a valid ledger at the define stage', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const data = readLedgerFile(dir);
    assert.equal(data.schemaVersion, 1);
    assert.equal(data.product, 'demo');
    assert.deepEqual(data.platforms, ['web', 'api']);
    assert.equal(data.stage, 'define');
    assert.equal(data.updatedAt, NOW);
    assert.equal(ledger(dir, ['validate']).code, 0);
  });

  test('refuses to overwrite an existing ledger', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const again = ledger(dir, [
      'init',
      '--product',
      'other',
      '--repo',
      'octo/other',
      '--platforms',
      'web',
    ]);
    assert.equal(again.code, 1);
    assert.match(again.stderr, /already exists/);
    assert.equal(readLedgerFile(dir).product, 'demo');
  });

  test('rejects a product name the schema does not allow, writing nothing', () => {
    const dir = makeFactoryDir();
    const result = ledger(dir, [
      'init',
      '--product',
      'Bad Name',
      '--repo',
      'octo/x',
      '--platforms',
      'web',
    ]);
    assert.equal(result.code, 3);
    assert.equal(existsSync(join(dir, 'ledger.json')), false);
  });
});

describe('ledger get', () => {
  test('prints the whole ledger, or one field by dotted path', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    assert.equal(JSON.parse(ledger(dir, ['get']).stdout).product, 'demo');
    assert.equal(ledger(dir, ['get', '--field', 'stage']).stdout, 'define');
    assert.equal(ledger(dir, ['get', '--field', 'platforms']).stdout, '["web","api"]');
    assert.equal(ledger(dir, ['get', '--field', 'gates.gate1.state']).stdout, 'null');
    ledger(dir, ['gate', 'gate1', 'pending', '--pr', '3']);
    assert.equal(ledger(dir, ['get', '--field', 'gates.gate1.state']).stdout, 'pending');
    assert.equal(ledger(dir, ['get', '--field', 'gates.gate1.pr']).stdout, '3');
  });

  test('explains what to do when there is no ledger', () => {
    const result = ledger(makeFactoryDir(), ['get']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /no ledger at .*ledger init/);
  });
});

describe('ledger set-stage', () => {
  test('changes the stage and the timestamp', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const result = ledger(dir, ['set-stage', 'build'], { FACTORY_NOW: '2026-12-17T09:30:00.000Z' });
    assert.equal(result.code, 0, result.stderr);
    const data = readLedgerFile(dir);
    assert.equal(data.stage, 'build');
    assert.equal(data.updatedAt, '2026-12-17T09:30:00.000Z');
  });

  test('a write that fails validation exits 3 and leaves the file byte-for-byte untouched', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const before = readFileSync(join(dir, 'ledger.json'));
    const result = ledger(dir, ['set-stage', 'shipping']);
    assert.equal(result.code, 3);
    assert.match(result.stderr, /nothing was written/);
    assert.match(result.stderr, /\/stage: must be one of/);
    assert.deepEqual(readFileSync(join(dir, 'ledger.json')), before);
    assert.deepEqual(strayFiles(dir), []);
  });

  test('"blocked" is only reachable through `ledger block`', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const result = ledger(dir, ['set-stage', 'blocked']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /ledger block/);
  });
});

describe('ledger gate', () => {
  test('records each gate and moves the stage to match', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const steps = [
      ['gate1', 'pending', '3', 'gate1'],
      ['gate1', 'passed', '3', 'build'],
      ['gate2', 'pending', '41', 'gate2'],
      // Until its release is published.
      ['gate2', 'passed', '41', 'gate2'],
    ];
    for (const [gate, state, pr, stage] of steps) {
      const result = ledger(dir, ['gate', gate, state, '--pr', pr]);
      assert.equal(result.code, 0, result.stderr);
      const data = readLedgerFile(dir);
      assert.deepEqual(data.gates[gate], { pr: Number(pr), state, at: NOW });
      assert.equal(data.stage, stage);
    }
  });

  test('rejects an unknown gate, an unknown state and a missing PR number', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    assert.equal(ledger(dir, ['gate', 'gate3', 'pending', '--pr', '3']).code, 1);
    assert.equal(ledger(dir, ['gate', 'gate1', 'merged', '--pr', '3']).code, 1);
    assert.equal(ledger(dir, ['gate', 'gate1', 'pending']).code, 1);
    assert.equal(ledger(dir, ['gate', 'gate1', 'pending', '--pr', '-2']).code, 1);
    assert.equal(readLedgerFile(dir).stage, 'define');
  });
});

describe('ledger validate', () => {
  test('passes a good ledger and reports each problem in a bad one with exit 3', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    assert.equal(ledger(dir, ['validate']).stdout, 'ledger ok');
    const data = readLedgerFile(dir);
    data.stage = 'nowhere';
    data.extra = true;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(data));
    const result = ledger(dir, ['validate']);
    assert.equal(result.code, 3);
    assert.match(result.stderr, /\/stage: must be one of/);
    assert.match(result.stderr, /unexpected property "extra"/);
  });

  test('reports a file that is not JSON with exit 3', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    writeFileSync(join(dir, 'ledger.json'), '{ half a ledger');
    const result = ledger(dir, ['validate']);
    assert.equal(result.code, 3);
    assert.match(result.stderr, /not valid JSON/);
  });

  test('catches rules the schema alone cannot express', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    const data = readLedgerFile(dir);
    data.stage = 'blocked'; // but no `blocked` record
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(data));
    const result = ledger(dir, ['validate']);
    assert.equal(result.code, 3);
    assert.match(result.stderr, /"blocked" exactly when \/blocked is set/);
  });
});

describe('ledger CLI', () => {
  test('rejects unknown commands, unknown flags and missing arguments with exit 1', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    assert.match(ledger(dir, ['frobnicate']).stderr, /unknown command/);
    assert.equal(ledger(dir, ['frobnicate']).code, 1);
    assert.equal(ledger(dir, ['get', '--colour']).code, 1);
    assert.equal(ledger(dir, ['set-stage']).code, 1);
    assert.equal(ledger(dir, []).code, 1);
    assert.equal(ledger(dir, ['--help']).code, 0);
  });

  test('journals every change to runs.jsonl', () => {
    const dir = makeFactoryDir();
    initLedger(dir);
    ledger(dir, ['set-stage', 'build']);
    ledger(dir, ['set-stage', 'nowhere']); // rejected: no journal line
    const journal = readJournal(dir);
    assert.deepEqual(
      journal.map((line) => [line.op, line.stage]),
      [
        ['init', 'define'],
        ['set-stage', 'build'],
      ],
    );
    assert.equal(journal[1].at, NOW);
  });
});

describe('resolveFactoryDir', () => {
  test('FACTORY_DIR wins', () => {
    assert.equal(
      resolveFactoryDir(tmpdir(), { FACTORY_DIR: join(tmpdir(), 'x') }),
      join(tmpdir(), 'x'),
    );
  });

  test('a git worktree resolves to the main checkout, so all agents share one ledger', () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'factory-git-')));
    try {
      const main = join(root, 'main');
      const git = (/** @type {string[]} */ ...args) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
          cwd: root,
          stdio: 'ignore',
        });
      git('init', '-q', main);
      git('-C', main, 'commit', '-q', '--allow-empty', '-m', 'base');
      git('-C', main, 'worktree', 'add', '-q', join(root, 'wt'));
      const fromWorktree = resolveFactoryDir(join(root, 'wt'), {});
      assert.equal(realpathSync.native(dirname(fromWorktree)), realpathSync.native(main));
      assert.equal(fromWorktree.endsWith('.factory'), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('outside a git repo it uses <cwd>/.factory', () => {
    const dir = makeFactoryDir();
    assert.equal(resolveFactoryDir(dir, {}), join(dir, '.factory'));
  });
});

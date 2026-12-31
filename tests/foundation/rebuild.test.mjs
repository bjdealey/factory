// @ts-check
// T09: rebuilding the ledger from GitHub, against recorded gh output (no network).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { rebuildLedger } from '../../plugins/factory/scripts/lib/rebuild.mjs';
import {
  NOW,
  ledger,
  makeFactoryDir,
  readLedgerFile,
  removeFactoryDirs,
} from './ledger-helpers.mjs';
import { extensionSettings, newExtensionKey } from '../../plugins/factory/scripts/lib/product.mjs';

after(removeFactoryDirs);

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const STUB = join(FIXTURES, 'gh', 'stub.mjs');
const STATES = ['fresh', 'gate1-pending', 'mid-build', 'gate2-pending', 'released'];

/**
 * @param {string} state
 * @param {Record<string, string>} [extra]
 */
function ghEnv(state, extra = {}) {
  return { FACTORY_GH_BIN: STUB, FACTORY_GH_FIXTURES: join(FIXTURES, 'gh', state), ...extra };
}

/** @param {string} state */
function expectedLedger(state) {
  return JSON.parse(readFileSync(join(FIXTURES, 'ledgers', `${state}.json`), 'utf8'));
}

/** @param {string} state */
function githubState(state) {
  const read = (/** @type {string} */ file) =>
    JSON.parse(readFileSync(join(FIXTURES, 'gh', state, file), 'utf8'));
  return {
    repo: read('repo.json'),
    specPrs: read('pr-spec.json'),
    releasePrs: read('pr-release.json'),
    issues: read('issues.json'),
    releases: read('releases.json'),
  };
}

describe('ledger rebuild', () => {
  for (const state of STATES) {
    test(`with no ledger, reproduces the "${state}" ledger exactly`, () => {
      const dir = makeFactoryDir();
      const args = ['rebuild', '--platforms', 'web,api', ...(state === 'fresh' ? ['--new'] : [])];
      const result = ledger(dir, args, ghEnv(state));
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(readLedgerFile(dir), expectedLedger(state));
      assert.equal(ledger(dir, ['validate']).code, 0);
    });
  }

  test('makes only read-only gh calls', () => {
    const dir = makeFactoryDir();
    const log = join(dir, 'gh-calls.jsonl');
    ledger(dir, ['rebuild', '--platforms', 'web'], ghEnv('mid-build', { FACTORY_GH_LOG: log }));
    const calls = readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line).slice(0, 2).join(' '));
    assert.deepEqual([...new Set(calls)].sort(), [
      'api repos/octo/demo/contents/spec/cycles?ref=abc',
      'api repos/octo/demo/issues/3/comments?per_page=100&page=1',
      'api repos/octo/demo/pulls/3/files?per_page=100&page=1',
      'issue list',
      'pr list',
      'pr view',
      'release list',
      'repo view',
    ]);
  });

  test('exits 4 and leaves the ledger untouched when GitHub is unreachable', () => {
    const dir = makeFactoryDir();
    ledger(dir, ['rebuild', '--platforms', 'web'], ghEnv('mid-build'));
    const before = readFileSync(join(dir, 'ledger.json'));
    const result = ledger(dir, ['rebuild'], ghEnv('released', { FACTORY_GH_OFFLINE: '1' }));
    assert.equal(result.code, 4);
    assert.match(result.stderr, /couldn't read GitHub.*error connecting/);
    assert.deepEqual(readFileSync(join(dir, 'ledger.json')), before);
  });

  test('keeps what GitHub cannot know: product name, platforms, runs, attempts and a block', () => {
    const dir = makeFactoryDir();
    const previous = expectedLedger('blocked'); // blocked while building, with one run
    previous.product = 'screen-compiler';
    previous.platforms = ['web'];
    previous.issues[1].attempts = 2;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(previous));
    const result = ledger(dir, ['rebuild'], ghEnv('gate2-pending'));
    assert.equal(result.code, 0, result.stderr);
    const data = readLedgerFile(dir);
    assert.equal(data.product, 'screen-compiler');
    assert.deepEqual(data.platforms, ['web']);
    assert.deepEqual(data.runs, previous.runs);
    assert.equal(data.issues.find((/** @type {any} */ i) => i.number === 5).attempts, 2);
    assert.equal(data.stage, 'blocked');
    assert.equal(data.blocked.reason, previous.blocked.reason);
    assert.equal(data.blocked.resumeStage, 'gate2');
  });

  test('repairs a ledger file that is not valid JSON', () => {
    const dir = makeFactoryDir();
    writeFileSync(join(dir, 'ledger.json'), '{ broken');
    const result = ledger(dir, ['rebuild', '--platforms', 'web,api'], ghEnv('released'));
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(readLedgerFile(dir), expectedLedger('released'));
  });

  test('reads platforms from apps/ folders, and asks for them when there are none', () => {
    const checkout = makeFactoryDir();
    const dir = join(checkout, '.factory');
    const noPlatforms = ledger(dir, ['rebuild', '--new'], ghEnv('fresh'));
    assert.equal(noPlatforms.code, 1);
    assert.match(noPlatforms.stderr, /--platforms/);
    mkdirSync(join(checkout, 'apps', 'api'), { recursive: true });
    mkdirSync(join(checkout, 'apps', 'web'), { recursive: true });
    assert.equal(ledger(dir, ['rebuild', '--new'], ghEnv('fresh')).code, 0);
    assert.deepEqual(readLedgerFile(dir).platforms, ['web', 'api']);
  });

  test('reads platforms from the committed settings before apps/, and refuses broken ones', () => {
    const checkout = makeFactoryDir();
    const dir = join(checkout, '.factory');
    const file = join(dir, 'product.json');
    mkdirSync(join(checkout, 'apps', 'web'), { recursive: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, '{"name": "player"');
    const broken = ledger(dir, ['rebuild', '--new'], ghEnv('fresh'));
    assert.equal(broken.code, 1);
    assert.match(broken.stderr, /\.factory\/product\.json can't be read/);
    assert.equal(existsSync(join(dir, 'ledger.json')), false);

    const settings = {
      ...{ name: 'player', owner: 'acme', factoryRepo: 'acme/factory', platforms: ['mobile'] },
      mobile: { id: 'com.example.player', stores: ['ios'], expoProject: '', ascApp: '' },
    };
    writeFileSync(file, JSON.stringify(settings));
    assert.equal(ledger(dir, ['rebuild', '--new'], ghEnv('fresh')).code, 0);
    assert.deepEqual(readLedgerFile(dir).platforms, ['mobile']);
  });

  test('reads an extension from its settings, and starts a ledger for one', () => {
    const checkout = makeFactoryDir();
    const dir = join(checkout, '.factory');
    mkdirSync(dir, { recursive: true });
    const extension = extensionSettings(['https://www.example.com/*'], [], newExtensionKey());
    const settings = { name: 'helper', owner: 'acme', factoryRepo: 'acme/factory' };
    writeFileSync(
      join(dir, 'product.json'),
      JSON.stringify({ ...settings, platforms: ['extension'], extension }),
    );
    assert.equal(ledger(dir, ['rebuild', '--new'], ghEnv('fresh')).code, 0);
    assert.deepEqual(readLedgerFile(dir).platforms, ['extension']);
  });

  test("won't start a ledger for a repo with nothing factory on GitHub, unless --new", () => {
    const checkout = makeFactoryDir();
    const dir = join(checkout, '.factory');
    const refused = ledger(dir, ['rebuild', '--platforms', 'web'], ghEnv('fresh'));
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /doesn't look like a factory product.*--new/);
    assert.equal(existsSync(dir), false, 'leaves no .factory folder behind');
    // Once a ledger exists, a rebuild of a fresh repo is just a repair.
    assert.equal(ledger(dir, ['rebuild', '--platforms', 'web', '--new'], ghEnv('fresh')).code, 0);
    assert.equal(ledger(dir, ['rebuild'], ghEnv('fresh')).code, 0);
  });
});

describe('rebuildLedger rules', () => {
  test('a release PR from an earlier cycle does not count once a new spec merges', () => {
    const github = githubState('released');
    github.specPrs = [
      ...github.specPrs,
      {
        number: 50,
        state: 'MERGED',
        createdAt: '2026-12-15T10:00:00Z',
        mergedAt: '2026-12-15T12:00:00Z',
      },
    ];
    github.issues = [
      ...github.issues,
      { number: 51, state: 'OPEN', labels: [{ name: 'factory:task' }, { name: 'factory:ready' }] },
    ];
    const rebuilt = rebuildLedger(/** @type {any} */ (github), null, {
      platforms: ['web'],
      now: NOW,
    });
    assert.equal(rebuilt.stage, 'build');
    assert.equal(rebuilt.gates.gate1?.pr, 50);
  });

  test('a new spec PR opened after a release means gate 1 again', () => {
    const github = githubState('released');
    github.specPrs = [
      ...github.specPrs,
      { number: 50, state: 'OPEN', createdAt: '2026-12-15T10:00:00Z', mergedAt: null },
    ];
    const rebuilt = rebuildLedger(/** @type {any} */ (github), null, {
      platforms: ['web'],
      now: NOW,
    });
    assert.equal(rebuilt.stage, 'gate1');
  });

  test('all task issues finished and no release PR yet means verify', () => {
    const github = githubState('gate2-pending');
    github.releasePrs = [];
    const rebuilt = rebuildLedger(/** @type {any} */ (github), null, {
      platforms: ['web'],
      now: NOW,
    });
    assert.equal(rebuilt.stage, 'verify');
  });

  test('a closed issue still labelled blocked counts as done, not as unfinished (CP7)', () => {
    const github = githubState('gate2-pending');
    github.releasePrs = [];
    const [first] = github.issues;
    github.issues = [
      ...github.issues,
      {
        ...first,
        number: 99,
        state: 'CLOSED',
        labels: [{ name: 'factory:task' }, { name: 'factory:blocked' }],
        closedByPullRequestsReferences: [],
      },
    ];
    const rebuilt = rebuildLedger(/** @type {any} */ (github), null, {
      platforms: ['web'],
      now: NOW,
    });
    assert.equal(rebuilt.issues.find((/** @type {any} */ i) => i.number === 99)?.state, 'done');
    assert.equal(rebuilt.stage, 'verify');
  });

  test('a released product already in operate stays in operate', () => {
    const previous = /** @type {any} */ ({ ...expectedLedger('released'), stage: 'operate' });
    const rebuilt = rebuildLedger(/** @type {any} */ (githubState('released')), previous, {
      now: NOW,
    });
    assert.equal(rebuilt.stage, 'operate');
  });
});

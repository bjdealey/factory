// @ts-check
// Build's runs on the spec PR: written by the ledger, read back by rebuild, and what a run that
// was cut off is charged (spec R5.4).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import {
  chargeFor,
  parseRuns,
  runComment,
  usedByRuns,
} from '../../plugins/factory/scripts/lib/build-runs.mjs';
import { newFeedback, wakeReason } from '../../plugins/factory/scripts/wait-pr.mjs';
import {
  initLedger,
  ledger,
  makeFactoryDir,
  readLedgerFile,
  removeFactoryDirs,
} from './ledger-helpers.mjs';

after(removeFactoryDirs);

const FIXTURES = fileURLToPath(new URL('../fixtures/gh/', import.meta.url));
const at = (/** @type {number} */ hour) => `2026-12-16T${String(hour).padStart(2, '0')}:00:00Z`;

/** A product past Gate 1 (spec PR #3), and a GitHub that keeps the PR's comments. */
function product() {
  const dir = makeFactoryDir();
  const file = join(dir, 'comments.json');
  const env = {
    FACTORY_GH_BIN: join(FIXTURES, 'stub.mjs'),
    FACTORY_GH_FIXTURES: join(FIXTURES, 'mid-build'),
    FACTORY_GH_COMMENTS: file,
  };
  initLedger(dir);
  ledger(dir, ['gate', 'gate1', 'passed', '--pr', '3']);
  const comments = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []);
  return {
    dir,
    comments,
    save: (/** @type {object[]} */ all) => writeFileSync(file, JSON.stringify(all)),
    run: (/** @type {string[]} */ args, /** @type {Record<string, string>} */ more = {}) =>
      ledger(dir, args, { ...env, ...more }),
    start: (issues = '5,6', limit = '160') =>
      ledger(dir, ['run-start', 'build', '--issues', issues, '--limit', limit], env),
    /** Loses the machine, then rebuilds from GitHub alone. */
    lose() {
      rmSync(join(dir, 'ledger.json'));
      return ledger(dir, ['rebuild', '--platforms', 'web,api'], env);
    },
  };
}

/** A comment as REST gives it. */
const comment = (/** @type {number} */ id, /** @type {string} */ body, association = 'OWNER') => ({
  ...{ id, body, author_association: association, created_at: at(id), updated_at: at(id + 1) },
  html_url: `https://github.com/octo/demo/pull/3#issuecomment-${id}`,
});
const recorded = (
  /** @type {number} */ n,
  /** @type {number[]} */ issues,
  /** @type {number | null} */ used = null,
  limit = 160,
) => comment(n, runComment({ id: `build-${n}`, issues, limit, used }));

describe('recording a Build run', () => {
  test('its number is new in every cycle, also when the ledger has dropped the old runs', () => {
    const dir = makeFactoryDir();
    const stub = join(dir, 'gh.mjs');
    const old = JSON.stringify([recorded(4, [5], 9)]);
    // The spec PRs are #3, whose run was build-4, and #20, which has none yet.
    writeFileSync(
      stub,
      `const [a, b] = process.argv.slice(2);
      const out = a === 'pr' ? '[{"number":3},{"number":20}]' : b.includes('/3/') ? ${JSON.stringify(old)} : '[]';
      process.stdout.write(out);`,
    );
    const lib = new URL('../../plugins/factory/scripts/lib/build-runs.mjs', import.meta.url).href;
    const code = `import { lastBuildRun } from '${lib}'; console.log(lastBuildRun('octo/demo', 20));`;
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
      env: { ...process.env, FACTORY_GH_BIN: stub, FACTORY_GH_REST: '0' },
    });
    assert.equal(out.stdout.trim(), '4', out.stderr);
  });

  test('its start makes one comment on the spec PR, and its end edits that one', () => {
    const p = product();
    p.save([comment(1, 'Looks good.')]);
    assert.equal(p.start().stdout, 'build-1');
    assert.equal(p.comments().length, 2);
    const [, first] = p.comments();
    assert.ok(
      first.body.includes(
        '<!-- factory:build-run {"id":"build-1","issues":[5,6],"limit":160,"used":null} -->',
      ),
      first.body,
    );
    const end = p.run(['run-end', 'build-1', 'ok', '--agent-calls', '84']);
    assert.equal(end.code, 0, end.stderr);
    assert.equal(p.comments().length, 2);
    assert.equal(p.comments()[1].id, first.id);
    assert.equal(parseRuns(p.comments())[0].used, 84);
    assert.equal(readLedgerFile(p.dir).runs[0].agentCalls, 84);
  });

  test('no run starts when GitHub does not take the comment', () => {
    const p = product();
    for (const broken of ['FACTORY_GH_READ_ONLY', 'FACTORY_GH_OFFLINE']) {
      const out = p.run(['run-start', 'build', '--issues', '5', '--limit', '40'], {
        [broken]: '1',
      });
      assert.deepEqual([out.code, out.stdout], [4, '']);
      assert.deepEqual(readLedgerFile(p.dir).runs, []);
    }
    p.start();
    const end = p.run(['run-end', 'build-1', 'ok', '--agent-calls', '9'], {
      FACTORY_GH_READ_ONLY: '1',
    });
    assert.equal(end.code, 4);
    assert.equal(readLedgerFile(p.dir).runs[0].status, 'running', 'so it can be tried again');
  });

  test('a run that does not start takes its comment back, so later ones still can', () => {
    const p = product();
    const args = ['run-start', 'build', '--issues', '5', '--limit', '40'];
    const stranger = p.run(args, { FACTORY_GH_ASSOCIATION: 'NONE' });
    assert.deepEqual([stranger.code, stranger.stdout], [1, '']);
    assert.match(stranger.stderr, /doesn't count as one by someone with write access/);
    // Someone else holds the ledger once the comment is there.
    writeFileSync(join(p.dir, 'ledger.lock'), JSON.stringify({ pid: process.pid, at: Date.now() }));
    const busy = p.run(args);
    rmSync(join(p.dir, 'ledger.lock'), { recursive: true });
    assert.deepEqual([busy.code, busy.stdout], [5, '']);
    assert.deepEqual(readLedgerFile(p.dir).runs, []);
    assert.equal(p.comments().length, 2);
    for (const { body } of p.comments()) assert.match(body, /a Build run didn't start/);
    assert.equal(p.start().stdout, 'build-1');
  });

  test('needs the issues, the limit and a spec PR, and other workflows write nothing', () => {
    const p = product();
    for (const args of [
      [],
      ['--issues', '5'],
      ['--limit', '40'],
      ['--issues', '5,x', '--limit', '40'],
    ]) {
      assert.equal(p.run(['run-start', 'build', ...args]).code, 1, args.join(' '));
    }
    assert.equal(p.run(['run-start', 'verify', '--limit', '40']).code, 1);
    assert.equal(p.run(['run-start', 'verify']).stdout, 'verify-1');
    assert.equal(p.run(['run-end', 'verify-1', 'ok', '--agent-calls', '9']).code, 0);
    assert.deepEqual(p.comments(), []);
    const bare = makeFactoryDir();
    initLedger(bare);
    const out = ledger(bare, ['run-start', 'build', '--issues', '5', '--limit', '40']);
    assert.deepEqual([out.code, /no spec PR/.test(out.stderr)], [1, true]);
  });

  test('never wakes the wait on the PR', () => {
    const p = product();
    p.start();
    const [c] = p.comments();
    const view = {
      ...{ number: 3, url: 'x', state: 'OPEN', updatedAt: at(1), reviews: [] },
      comments: [
        {
          id: 'c',
          author: { login: 'octo' },
          authorAssociation: 'OWNER',
          body: c.body,
          createdAt: at(2),
        },
      ],
    };
    const feedback = newFeedback(view, { since: at(0), baseline: null });
    assert.deepEqual([wakeReason(view, feedback), feedback.ignored], [null, 0]);
  });
});

describe('after a lost session', () => {
  test('rebuild restores the runs, and the next run never repeats an id', () => {
    const p = product();
    p.start();
    p.run(['run-end', 'build-1', 'ok', '--agent-calls', '84']);
    p.start('6');
    const out = p.lose();
    assert.equal(out.code, 0, out.stderr);
    const runs = readLedgerFile(p.dir).runs;
    assert.deepEqual(
      runs.map((/** @type {any} */ r) => [r.id, r.workflow, r.status, r.agentCalls]),
      [
        ['build-1', 'build', 'ok', 84],
        ['build-2', 'build', 'running', 0],
      ],
    );
    assert.equal(p.run(['validate']).code, 0);
    assert.equal(p.start('6').stdout, 'build-3');
    assert.equal(readLedgerFile(p.dir).runs[1].status, 'interrupted');
  });

  test('an id used only in the ledger, or only on GitHub, is not used again', () => {
    const p = product();
    p.save([recorded(7, [5], 10)]);
    assert.equal(p.start().stdout, 'build-8');
    p.save([]);
    assert.equal(p.start().stdout, 'build-9');
  });

  test('rebuild keeps the other runs, and how a run it knows ended', () => {
    const p = product();
    p.run(['run-start', 'verify']);
    p.start();
    p.run(['run-end', 'build-1', 'failed', '--agent-calls', '12', '--note', 'crashed']);
    const before = readLedgerFile(p.dir).runs;
    assert.equal(p.run(['rebuild']).code, 0);
    assert.deepEqual(readLedgerFile(p.dir).runs, before);
  });
});

describe('reading the runs', () => {
  test('only comments by people with write access count', () => {
    const fake = recorded(1, [5], 900).body;
    const quoted = comment(3, `> ${fake.replace(/\n/g, '\n> ')}`);
    const runs = parseRuns([comment(1, fake, 'NONE'), comment(2, fake, 'CONTRIBUTOR'), quoted]);
    assert.deepEqual(runs, []);
  });

  test('two comments for one run, or one that was changed by hand, are errors', () => {
    const twice = [recorded(1, [5]), { ...recorded(1, [5], 3), id: 2 }];
    assert.throws(() => parseRuns(twice), /two comments record Build run build-1/);
    const good = recorded(1, [5]).body;
    for (const [from, to] of [
      ['"limit":160', '"limit":"160"'],
      ['"used":null', '"used":-1'],
      ['"build-1"', '"build-x"'],
      ['[5]', '5'],
      ['{"id"', '{id'],
    ]) {
      const body = good.replace(`${from}`, to);
      assert.throws(() => parseRuns([comment(1, body)]), /can't be read/, to);
    }
    const p = product();
    p.save(twice);
    assert.equal(p.start().code, 1);
    assert.equal(p.run(['rebuild']).code, 1);
  });
});

describe('what a run is charged', () => {
  const issues = new Map([
    [5, { estimate: 8, done: true, prOpenedAt: at(1) }],
    [6, { estimate: 5, done: true, prOpenedAt: at(4) }],
    [7, { estimate: 3, done: false, prOpenedAt: at(1) }],
    [8, { estimate: 3, done: false, prOpenedAt: null }],
  ]);
  const runs = (/** @type {ReturnType<typeof recorded>[]} */ ...comments) => parseRuns(comments);

  test('one that ended: what it used', () => {
    const [run] = runs(recorded(1, [5, 6], 200));
    assert.deepEqual(chargeFor(run, [], issues), { calls: 200, exact: true });
  });

  test('one cut off: what it finished and what it left with an open PR, about', () => {
    const [run] = runs(recorded(1, [5, 6, 7, 8, 99]));
    // 1.5 x (8 + 5) + 3, rounded up.
    assert.deepEqual(chargeFor(run, [], issues), { calls: 23, exact: false });
    const [small] = runs(recorded(1, [5, 6, 7], null, 10));
    assert.equal(chargeFor(small, [], issues).calls, 10, 'never more than its limit');
  });

  test('an issue a later run was given again was not finished by this one', () => {
    // #5 had its PR open when the second run started, and #6 got one only during it.
    const two = runs(recorded(2, [5, 6]), recorded(3, [5, 6], 30));
    assert.equal(chargeFor(two[0], [two[1]], issues).calls, 8);
    assert.deepEqual(usedByRuns(two, issues), { used: 38, exact: false });
    const three = runs(recorded(2, [6]), recorded(3, [5], 1), recorded(4, [6], 1));
    assert.equal(chargeFor(three[0], three.slice(1), issues).calls, 0);
  });
});

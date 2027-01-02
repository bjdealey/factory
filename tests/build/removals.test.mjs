// @ts-check
// ADR 17: a PR may remove the tests that the merged approval lists for its issue, and nothing else.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDiff } from '../../plugins/factory/scripts/lib/constraint-check.mjs';
import { issueOf } from '../../plugins/factory/scripts/lib/removals.mjs';
import { cloud, dir, recorded, removeClouds } from '../fixtures/gh-rest/cloud.mjs';

after(removeClouds);

const FILE = 'apps/web/src/list.test.tsx';
const LISTED = [{ file: FILE, test: 'sorts by price' }];
const WHOLE = [{ file: FILE, test: null }];

/** A test of two assertions, each line with this mark. @param {string} mark @param {string} name @param {string} [pad] */
const block = (mark, name, pad = '') =>
  [`it('${name}', () => {`, '  expect(a).toBe(1);', '  expect(b).toBe(2);', '});'].map(
    (line) => `${mark}${pad}${line}`,
  );

/**
 * @param {string[] | string[][]} lines one hunk, or more
 * @param {{ from?: string, to?: string, deleted?: boolean }} [options]
 */
function diff(lines, { from = FILE, to = from, deleted = false } = {}) {
  const hunks = /** @type {string[][]} */ (Array.isArray(lines[0]) ? lines : [lines]);
  return [
    `diff --git a/${from} b/${to}`,
    ...(deleted ? ['deleted file mode 100644'] : []),
    ...(from === to ? [] : ['similarity index 60%', `rename from ${from}`, `rename to ${to}`]),
    `--- a/${from}`,
    deleted ? '+++ /dev/null' : `+++ b/${to}`,
    ...hunks.flatMap((hunk) => ['@@ -1,9 +1,9 @@ describe("list", () => {', ...hunk]),
    '',
  ].join('\n');
}
/** What git says of a change to the file. @param {string} was @param {string} now */
function gitDiff(was, now) {
  const at = mkdtempSync(join(dir, 'diff-'));
  const git = (/** @type {string[]} */ ...args) =>
    spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: at, encoding: 'utf8' }).stdout;
  mkdirSync(join(at, dirname(FILE)), { recursive: true });
  git('init', '-q');
  writeFileSync(join(at, FILE), was);
  git('add', '.');
  writeFileSync(join(at, FILE), now);
  return git('diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/');
}
/** @param {string} text @param {{ file: string, test: string | null }[]} [removals] */
const rules = (text, removals) => checkDiff(text, { removals }).map((f) => f.rule);

describe('an approved removal', () => {
  /** @type {[string, string[] | string[][], string?][]} what goes, and the listed name if it's another */
  const allowed = [
    ['a test', [...block(' ', 'filters'), ' ', ...block('-', 'sorts by price'), '-']],
    ['one in a describe block', block('-', 'sorts by price', '    ')],
    [
      'one with its describe block and its import',
      [
        ...["-import { sort } from './sort';", ' ', "-describe('sort', () => {"],
        ...[...block('-', 'sorts by price', '  '), '-});'],
      ],
    ],
    [
      'only an assertion of it',
      [" it('sorts by price', () => {", '-  expect(a).toBe(1);', '   expect(b).toBe(2);', ' });'],
    ],
    [
      'an assertion near its start, when the diff ends before the test does',
      [" it('sorts by price', () => {", '-  expect(a).toBe(1);', '   one();', '   two();'],
    ],
    [
      'one replaced by a smaller test',
      [
        ...block('-', 'sorts by price').slice(0, 3),
        ...["+it('sorts by name', () => {", '+  expect(c).toBe(3);', ' });'],
      ],
    ],
    [
      'one in several lines, with brackets in its text',
      [
        ...['-it(', "-  'sorts by price',", '-  async () => {', '-    // :) " and the rest of it.'],
        ...["-    render(<List label=')' />);", '-    expect(/[(]/.test(`(${f({})}`)).toBe(true);'],
        ...['-  },', '-  5_000,', '-);'],
      ],
    ],
    [
      'one with an apostrophe in its page, and a regex that it returns',
      [
        ...["-it('sorts by price', () => {", "-  render(<p>Don't</p>);"],
        ...['-  const find = () => { return /[(]/; };', '-  expect(a).toBe(1);', '-});'],
      ],
    ],
    [
      'an it.each, by its name as written',
      [
        ...['-it.each([', '-  [1, 2],', "-])('sorts by %s', (a, b) => {"],
        ...['-  expect(a).toBe(b);', '-});'],
      ],
      'sorts by %s',
    ],
    [
      'a template-string name, as written',
      ['-it(`sorts by ${key}`, () => {', '-  expect(a).toBe(1);', '-});'],
      'sorts by ${key}',
    ],
    [
      'a name with an escaped quote',
      ["-it('can\\'t sort', () => {", '-  expect(a).toBe(1);', '-});'],
      "can't sort",
    ],
  ];
  for (const [name, lines, test = 'sorts by price'] of allowed) {
    it(`allows ${name}`, () => {
      const text = diff(lines);
      assert.notDeepEqual(rules(text), [], 'refused without it');
      assert.deepEqual(checkDiff(text, { removals: [{ file: FILE, test }] }), []);
      assert.notDeepEqual(rules(text, [{ file: FILE, test: 'another' }]), []);
      assert.notDeepEqual(rules(text, [{ file: 'e2e/a.spec.ts', test }]), []);
    });
  }

  const start = "-it('sorts by price', () => {";
  /** @type {[string, string[] | string[][], string?][]} */
  const refused = [
    [
      'another test beside it',
      [...block('-', 'sorts by price'), '-', ...block('-', 'filters')],
      "it('filters'",
    ],
    [
      "a neighbour's assertion in the same hunk",
      [
        ...block('-', 'sorts by price'),
        ...[" it('filters', () => {", '-  expect(c).toBe(3);', '   expect(d).toBe(4);', ' });'],
      ],
    ],
    [
      "a neighbour's assertion, moved into another test",
      [
        ...[
          " it('filters', () => {",
          '-  expect(c).toBe(3);',
          ' });',
          ...block('-', 'sorts by price'),
        ],
        ...[" it('new', () => {", '+  expect(c).toBe(3);', ' });'],
      ],
    ],
    [
      'an assertion whose test the diff does not show',
      [
        block('-', 'sorts by price'),
        ['   render();', '-  expect(c).toBe(3);', '   more();', ' });'],
      ],
    ],
    [
      'two tests with its name',
      [block('-', 'sorts by price'), block('-', 'sorts by price', '  ')],
      'more than one test',
    ],
    [
      'it while another with its name stays',
      [...block('-', 'sorts by price'), ' ', ...block(' ', 'sorts by price')],
      'more than one test',
    ],
    ['a renamed neighbour', ["-it('filters', () => {", ...block('-', 'sorts by price')]],
    [
      'a test inside it',
      [start, "-  it('inner', () => {", '-    expect(a).toBe(1);', '-  });', '-});'],
      'has another test in it',
    ],
    [
      'a subtest of node:test inside it',
      [start, "-  await t.test('inner', () => {", '-    expect(a).toBe(1);', '-  });', '-});'],
      'has another test in it',
    ],
    [
      'a describe block with its name',
      ["-describe('sorts by price', () => {", ...block('-', 'x', '  ')],
    ],
    [
      'a describe.each round a neighbour',
      [...block('-', 'sorts by price'), '-describe.each([1])('],
    ],
    [
      'a name that a template makes',
      ['-it(`sorts by ${key}`, () => {', '-  expect(a).toBe(1);', '-});'],
    ],
    [
      'a name put together from parts',
      ["-it('sorts by price' + x, () => {", '-  expect(1);', '-});'],
    ],
    [
      'a name that an it.each makes',
      ["-it.each([1])('sorts by %s', () => {", '-  expect(1);', '-});'],
    ],
    [
      'another test on its last line',
      [start, "-  expect(1); }); it('x', () => { expect(2); });"],
      "ends can't be told",
    ],
    [
      'what follows on its last line',
      [start, '-  expect(1);', '-}); expect(2);'],
      "ends can't be told",
    ],
    [
      'a test of which a word in its page hides the end',
      [start, '-  render(<p>a ( b</p>);', '-  expect(1);', '-});'],
      "ends can't be told",
    ],
    ['a test under a name of its own', [...block('-', 'sorts by price'), "-itSlow('x', run);"]],
    [
      'what an apostrophe in JSX would hide',
      [
        ...[" it('sorts by price', () => {", "   render(<p>don't) }) won't</p>);", ' });'],
        ...[' afterEach(() => {', '-  expect(calls).toBe(1);', ' });'],
      ],
      "ends can't be told",
    ],
    [
      'what a stray backtick would hide',
      [
        ...[" it('sorts by price', () => {", '   render(<p>a ` b</p>);', ' });'],
        ...[' afterEach(() => {', '-  expect(calls).toBe(1);', ' });'],
      ],
      "ends can't be told",
    ],
    [
      'what two stray backticks would hide',
      [
        ...[" it('sorts by price', () => {", '   render(<p>a ` b</p>);', ' });'],
        ...[' afterEach(() => {', '-  expect(calls).toBe(1);', '   render(<p>a ` b</p>);', ' });'],
      ],
      "ends can't be told",
    ],
    [
      'a name that is only in a comment',
      ["-// it('sorts by price', () => {", '-  expect(a).toBe(1);'],
    ],
    ["the end of a neighbour's assertion", [...block('-', 'sorts by price'), '-  ).toBe(3);']],
    ['a helper that asserts', [...block('-', 'sorts by price'), '-const expectOpen = () => {};']],
  ];
  for (const [name, lines, says = "isn't shown to be in an approved test"] of refused) {
    it(`doesn't allow ${name}`, () => {
      const found = checkDiff(diff(lines), { removals: LISTED });
      assert.ok(found.length, 'no findings');
      for (const { rule, problem, fix } of found) {
        assert.ok(['deleted-test', 'removed-assertion'].includes(rule));
        assert.ok(problem.includes(says), problem);
        assert.match(
          fix,
          /remove only the test "sorts by price" in apps\/web\/src\/list\.test\.tsx/,
        );
      }
    });
  }

  it('takes the whole file only when the whole file is listed', () => {
    const gone = diff([...block('-', 'sorts by price'), ...block('-', 'filters')], {
      deleted: true,
    });
    const [found] = checkDiff(gone, { removals: LISTED });
    assert.equal(found.rule, 'deleted-test');
    assert.match(found.problem, /approved test: it\('filters'/);
    assert.deepEqual(rules(gone, WHOLE), []);
    assert.deepEqual(rules(gone, [...LISTED, { file: FILE, test: 'filters' }]), []);
    assert.deepEqual(rules(gone, [{ file: 'e2e/a.spec.ts', test: null }]), ['deleted-test']);
    const both = diff([...block('-', 'sorts by price'), ...block('-', 'filters')]);
    assert.deepEqual(rules(both, WHOLE), []);
  });

  describe('with the file as it was', () => {
    const body = ['one();', 'two();', 'three();', 'four();', 'five();'];
    const long = (/** @type {string} */ name) => [
      ...[`  it('${name}', () => {`, ...body.map((line) => `    ${line}`)],
      ...['    expect(a).toBe(1);', '    expect(b).toBe(2);', '  });'],
    ];
    const group = (/** @type {string} */ name, /** @type {string[][]} */ ...tests) =>
      [`describe('${name}', () => {`, ...tests.flat(), '});', ''].join('\n');
    const WAS = group('a', long('sorts by price'), long('filters'));
    const less = (/** @type {string} */ text, /** @type {number} */ from, count = 1) =>
      text.split('\n').toSpliced(from, count).join('\n');
    /** @param {string} was @param {string} now @param {Map<string, string | null>} [before] */
    const found = (was, now, before = new Map([[FILE, was]])) =>
      checkDiff(gitDiff(was, now), { removals: LISTED, before });

    it('allows an assertion far below the name, and only of that test', () => {
      const line = WAS.split('\n').indexOf('    expect(b).toBe(2);');
      assert.notDeepEqual(rules(gitDiff(WAS, less(WAS, line)), LISTED), []);
      assert.deepEqual(found(WAS, less(WAS, line)), []);
      const [other] = found(WAS, less(WAS, line + 9));
      assert.match(other.problem, /approved test: expect\(b\)/);
    });

    it('refuses either of two tests with its name, however far apart', () => {
      const was =
        group('a', long('sorts by price')) + '\n'.repeat(9) + group('b', long('sorts by price'));
      for (const from of [1, 21]) {
        const now = less(was, from, 9);
        assert.deepEqual(rules(gitDiff(was, now), LISTED), [], 'the diff alone shows one');
        assert.match(found(was, now)[0].problem, /more than one test named "sorts by price"/);
      }
    });

    it('counts a second one that is not at the start of its line, or whose table is odd', () => {
      for (const second of [
        "if (fast) it('sorts by price', () => {});",
        'for (const a of b) test.skip("sorts by price", () => {});',
        "it.each([<p>a ( b</p>])('sorts by price', () => {});",
        "it.each([\n  <p>a ( b</p>,\n])('sorts by price', () => {});",
      ]) {
        const was = `${WAS}${'\n'.repeat(9)}${second}\n`;
        assert.match(found(was, less(was, 1, 9))[0].problem, /more than one test/, second);
      }
    });

    it("refuses when the file isn't the one that the diff was made from, or can't be read", () => {
      const now = less(WAS, 1, 9);
      assert.deepEqual(found(WAS, now), []);
      assert.deepEqual(found(WAS, now, new Map([[FILE, WAS.replaceAll('\n', '\r\n')]])), []);
      for (const was of [`\n${WAS}`, WAS.replace('three', 'tree'), ''])
        assert.match(found(WAS, now, new Map([[FILE, was]]))[0].problem, /isn't what the diff/);
      for (const before of [new Map(), new Map([[FILE, null]])])
        assert.match(found(WAS, now, before)[0].problem, /can't be read/);
    });
  });

  it('goes by the path that the tests had, and takes no renamed file for one of its tests', () => {
    const lines = block('-', 'sorts by price');
    const to = 'apps/web/src/table.test.tsx';
    assert.deepEqual(rules(diff(lines, { to }), WHOLE), []);
    assert.deepEqual(rules(diff(lines, { to }), LISTED), ['deleted-test', 'removed-assertion']);
    const other = diff(lines, { from: to, to: FILE });
    for (const list of [WHOLE, LISTED])
      assert.deepEqual(rules(other, list), ['deleted-test', 'removed-assertion']);
    const away = diff([' x'], { to: 'docs/list.tsx' });
    assert.deepEqual(rules(away, LISTED), ['deleted-test']);
    assert.deepEqual(rules(away, WHOLE), []);
  });

  it('takes a flow only as a whole', () => {
    const file = 'apps/mobile/.maestro/home.yaml';
    const text = diff(['-- assertVisible: Saved'], { from: file });
    assert.deepEqual(rules(text, [{ file, test: 'home' }]), ['removed-assertion']);
    assert.deepEqual(rules(text, [{ file, test: null }]), []);
  });

  it('leaves every other rule as it is', () => {
    const skipped = diff([...block('-', 'sorts by price'), "+it.skip('x', () => {});"]);
    const silenced = diff([...block('-', 'sorts by price'), '+// @ts-ignore']);
    for (const list of [LISTED, WHOLE]) {
      assert.deepEqual(rules(skipped, list), ['skipped-test']);
      assert.deepEqual(rules(silenced, list), ['suppression']);
    }
    const file = 'apps/extension/e2e/list.spec.ts';
    const flow = diff(block('-', 'a @smoke'), { from: file });
    assert.deepEqual(rules(flow, [{ file, test: null }]), ['skipped-test']);
    for (const path of ['spec/design/list.test.ts', 'apps/extension/e2e/factory/a.spec.ts'])
      assert.deepEqual(
        rules(diff(['-x'], { from: path, deleted: true }), [{ file: path, test: null }]),
        ['protected-path'],
      );
  });
});

describe('the issue that a PR is for', () => {
  const pull = { headRefName: 'feat/7-list', isCrossRepository: false, url: '' };
  /** @param {string | null} body @param {object} [more] */
  const of = (body, more) => issueOf({ ...pull, body, ...more }, 'octo/todo-app');

  it('is the one it closes, when its branch has the same number', () => {
    assert.deepEqual(of('Closes #7\n\nA new list.'), { issue: 7 });
    assert.deepEqual(of('fixes #7', { headRefName: 'fix/7-list' }), { issue: 7 });
  });

  it('is none when it closes none or two, or its branch names another', () => {
    for (const body of [null, '', 'About #7', '`Closes #7`', '<!-- Closes #7 -->', 'Closes a/b#7'])
      assert.match(JSON.stringify(of(body)), /closes no issue/, String(body));
    assert.match(JSON.stringify(of('Closes #7, closes #8')), /closes #7 and #8/);
    for (const headRefName of [
      ...['feat/8-list', 'feat/77-list', 'feat/07-list', 'feat/7', 'feat/list-7', 'chore/7-list'],
      ...['x/feat/7-list', '7-list', 'feat/7list'],
    ])
      assert.match(
        JSON.stringify(of('Closes #7', { headRefName })),
        /isn't named for/,
        headRefName,
      );
    assert.match(JSON.stringify(of('Closes #7', { isCrossRepository: true })), /fork/);
  });
});

describe('constraint-check.mjs --pr and merge-pr.mjs', () => {
  const script = (/** @type {string} */ name) =>
    fileURLToPath(new URL(`../../plugins/factory/scripts/${name}`, import.meta.url));
  const old = recorded['/pulls/65'];
  const repo = old.base.repo;
  const sha = 'a'.repeat(40);
  const open = {
    ...old,
    ...{ number: 70, state: 'open', merged: false, merged_at: null, draft: false, mergeable: true },
    html_url: 'https://github.com/octo/todo-app/pull/70',
    body: 'Closes #7',
    base: { ref: 'develop', sha: 'b', repo },
    head: { ref: 'feat/7-list', sha, repo },
  };
  const done = { ...open, state: 'closed', merged: true, merged_at: '2026-10-01T00:00:00Z' };
  const spec = {
    ...done,
    ...{ number: 60, merge_commit_sha: 'spec1', base: { ref: 'main', sha: 'm', repo } },
  };
  const path = 'spec/cycles/list/approval.json';
  const approval = {
    ...{ cycle: 'list', issues: [7, 8], buildBudget: 40 },
    removals: { 7: LISTED, 8: [{ file: FILE, test: 'filters' }] },
  };
  const content = (/** @type {unknown} */ value) => ({
    content: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString(
      'base64',
    ),
  });
  /** A PR's change to the file, and the file before it. @param {string} was @param {string} now */
  const change = (was, now) => ({
    'pr diff': gitDiff(was, now),
    [`/contents/${FILE}`]: { type: 'file', encoding: 'base64', ...content(was) },
  });
  const good = {
    '/pulls/70': open,
    '/pulls/60': spec,
    '/pulls/60/files': [{ filename: path, status: 'added' }],
    [`/contents/${path}`]: content(approval),
    ...change([...block('', 'sorts by price'), ''].join('\n'), ''),
    [`/compare/develop...${sha}`]: { merge_base_commit: { sha: 'base1' } },
    [`/commits/${sha}/check-runs`]: {
      total_count: 1,
      check_runs: [
        {
          ...{ id: 1, name: 'ci', status: 'completed', conclusion: 'success' },
          ...{ details_url: 'https://ci/1', check_suite: { id: 1 }, app: { id: 1 } },
        },
      ],
    },
    [`/commits/${sha}/status`]: { total_count: 0, state: 'pending', statuses: [] },
    '/actions/runs': { total_count: 0, workflow_runs: [] },
    '/pulls': [],
    'PUT /pulls/70/merge': { merged: true },
    '/git/ref/heads/feat/7-list': { object: { sha: 'newer' } },
  };
  const LEDGER = { repo: 'octo/todo-app', gates: { gate1: { pr: 60, state: 'passed' } } };

  /** Both, on the same GitHub. @param {Record<string, unknown>} [answers] @param {unknown} [ledger] */
  function both(answers = {}, ledger = LEDGER) {
    const factory = mkdtempSync(join(dir, 'factory-'));
    if (ledger !== null)
      writeFileSync(
        join(factory, 'ledger.json'),
        typeof ledger === 'string' ? ledger : JSON.stringify(ledger),
      );
    /** @param {string} name @param {string[]} args */
    const run = (name, args) => {
      const gh = cloud({ ...good, ...answers });
      const out = spawnSync(process.execPath, [script(name), ...args], {
        encoding: 'utf8',
        env: { ...gh.env, FACTORY_DIR: factory, FACTORY_MERGE_POLL_MS: '1' },
      });
      return {
        ...{ status: out.status, json: JSON.parse(out.stdout || 'null'), stderr: out.stderr },
        ...{ calls: gh.calls(), writes: gh.writes() },
      };
    };
    const at = ['--repo', 'octo/todo-app'];
    return {
      check: run('constraint-check.mjs', ['--pr', '70', ...at]),
      merge: run('merge-pr.mjs', ['70', ...at, '--subject', 'feat: list (#70)']),
    };
  }
  /** @param {ReturnType<typeof both>} result @param {RegExp} [why] */
  function refuses({ check, merge }, why) {
    assert.equal(check.status, 1, JSON.stringify(check));
    assert.equal(check.json.ok, false);
    assert.equal(merge.status, 1, JSON.stringify(merge));
    assert.match(merge.json.reason, /deleted-test in apps/);
    assert.ok(!merge.writes.some(([call]) => String(call).startsWith('PUT')));
    if (!why) return;
    assert.match(check.json.note, why);
    assert.match(merge.json.reason, why);
  }

  it('let through what the merged approval lists for the issue, read at the merge commit', () => {
    const merged = { ...done, merge_commit_sha: 'done1' };
    const { check, merge } = both();
    assert.deepEqual([check.status, check.json], [0, { ok: true, findings: [] }]);
    // The stand-in never shows it as merged, but it was asked to.
    assert.ok(merge.writes.some(([call]) => call === 'PUT /pulls/70/merge'));
    for (const { calls } of [check, merge]) {
      const read = calls.flat().filter((/** @type {string} */ a) => a.includes('approval.json'));
      assert.deepEqual(read, [`repos/octo/todo-app/contents/${path}?ref=spec1`]);
    }
    for (const { calls } of [check, merge]) {
      const read = calls.flat().filter((/** @type {string} */ a) => a.includes(`contents/${FILE}`));
      assert.deepEqual(read, [`repos/octo/todo-app/contents/${FILE}?ref=base1`]);
    }
    const again = both({ '/pulls/70@4': merged }).merge;
    assert.equal(again.status, 0, JSON.stringify(again.json));
  });

  it('refuse one that is not in the approval, or that another issue lists', () => {
    for (const name of ['groups', 'filters']) {
      const result = both(change([...block('', name), ''].join('\n'), ''));
      refuses(result);
      assert.match(result.check.json.findings[0].fix, /remove only the test "sorts by price"/);
    }
    const eight = { ...open, body: 'Closes #8', head: { ...open.head, ref: 'feat/8-x' } };
    refuses(both({ '/pulls/70': eight }));
    const none = { ...approval, removals: { 8: LISTED } };
    refuses(both({ [`/contents/${path}`]: content(none) }), /lists none for #7/);
  });

  it("refuse one that is only on a branch, or in a spec PR that isn't merged into main", () => {
    const without = { ...approval, removals: undefined };
    const onBranch = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n+${JSON.stringify(approval)}\n`;
    const result = both({
      [`/contents/${path}`]: content(without),
      'pr diff': `${good['pr diff']}${onBranch}`,
    });
    refuses(result, /lists none for #7/);
    assert.ok(result.check.json.findings.some((/** @type {any} */ f) => f.file === path));
    for (const pr of [
      { ...spec, state: 'open', merged: false, merged_at: null },
      { ...spec, base: { ...spec.base, ref: 'develop' } },
    ])
      refuses(both({ '/pulls/60': pr }), /isn't merged into main/);
  });

  it("refuse when the PR doesn't say one issue", () => {
    refuses(both({ '/pulls/70': { ...open, body: 'Closes #7, closes #8' } }), /exactly one issue/);
    refuses(both({ '/pulls/70': { ...open, body: null } }), /exactly one issue/);
    const head = { ...open.head, ref: 'feat/8-list' };
    refuses(both({ '/pulls/70': { ...open, head } }), /isn't named for that issue/);
  });

  it("allow nothing, and say so, when the approval or the ledger can't be used", () => {
    refuses(both({ [`/contents/${path}`]: content('{') }), /can't be read: .*isn't JSON/);
    const wrong = { ...approval, removals: { 7: [] } };
    refuses(both({ [`/contents/${path}`]: content(wrong) }), /can't be read: .*is wrong/);
    /** @type {[unknown, RegExp][]} */
    const ledgers = [
      [null, /no factory ledger/],
      ['{', /ledger can't be read/],
      ['null', /isn't for octo\/todo-app/],
      [{ ...LEDGER, repo: 'octo/other' }, /isn't for octo\/todo-app/],
      [{ repo: LEDGER.repo, gates: {} }, /no spec PR/],
    ];
    for (const [ledger, why] of ledgers) refuses(both({}, ledger), why);
  });

  it("exit 4 when GitHub can't say what was approved, or what the file was", () => {
    for (const path of ['/pulls/60', `/compare/develop...${sha}`, `/contents/${FILE}`]) {
      const { check, merge } = both({ [path]: { status: 502, body: { message: 'No' } } });
      assert.equal(check.status, 4, JSON.stringify(check));
      assert.equal(check.json.ok, false);
      assert.equal(merge.status, 4, path);
      assert.match(merge.json.error, /^nothing was merged: /);
      assert.ok(!merge.writes.some(([call]) => String(call).startsWith('PUT')));
    }
  });

  it('refuse when the file as it was is not there, or GitHub gives no text of it', () => {
    const gone = { status: 404, body: { message: 'Not Found' } };
    for (const answers of [
      { [`/contents/${FILE}`]: gone },
      { [`/compare/develop...${sha}`]: gone },
      { [`/contents/${FILE}`]: { type: 'file', encoding: 'none', content: '' } },
      { [`/contents/${FILE}`]: { type: 'symlink', target: 'x' } },
    ]) {
      const result = both(answers);
      refuses(result);
      assert.match(result.check.json.findings[0].problem, /can't be read/);
    }
  });

  it('judge by the whole file, not by what the diff shows of it', () => {
    const lines = ['one();', 'two();', 'three();', 'four();', 'five();', 'expect(a).toBe(1);'];
    const long = ["  it('sorts by price', () => {", ...lines.map((l) => `    ${l}`), '  });'];
    const text = (/** @type {string[][]} */ ...groups) =>
      groups
        .flatMap((g, i) => [`describe('${i}', () => {`, ...g, '});', ...Array(9).fill('')])
        .join('\n');
    refuses(both(change(text(long, long), text(long, []))));
    refuses(both(change(text(long, long), text([], long))));
    const { check, merge } = both(change(text(long), text(long.toSpliced(6, 1))));
    assert.deepEqual([check.status, check.json], [0, { ok: true, findings: [] }]);
    assert.ok(merge.writes.some(([call]) => call === 'PUT /pulls/70/merge'));
  });

  it('check and merge a PR that removes nothing without reading any approval', () => {
    const answers = { 'pr diff': '', '/pulls/60': { status: 502, body: { message: 'No' } } };
    const { check, merge } = both(answers, null);
    assert.deepEqual([check.status, check.json], [0, { ok: true, findings: [] }]);
    assert.ok(merge.writes.some(([call]) => call === 'PUT /pulls/70/merge'));
    for (const { calls } of [check, merge])
      assert.ok(!calls.flat().some((/** @type {string} */ a) => a.includes('/pulls/60')));
  });

  it('allow nothing for a diff without a PR', () => {
    const file = join(dir, 'removes.diff');
    writeFileSync(file, good['pr diff']);
    const args = [script('constraint-check.mjs'), '--diff', file];
    const out = spawnSync(process.execPath, args, { encoding: 'utf8', env: cloud(good).env });
    assert.equal(out.status, 1);
    assert.equal(JSON.parse(out.stdout).findings[0].rule, 'deleted-test');
  });
});

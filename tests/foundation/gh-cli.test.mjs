// @ts-check
// scripts/gh.mjs, the one GitHub command agents get (R2.1, R2.5): what it lets through, what it
// refuses, and that nothing public names a Railway address.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cloud, dir, recorded, removeClouds } from '../fixtures/gh-rest/cloud.mjs';

after(removeClouds);

const CLI = fileURLToPath(new URL('../../plugins/factory/scripts/gh.mjs', import.meta.url));
const REPO = ['--repo', 'octo/todo-app'];
const URL_TEXT = 'https://app-staging-1a2b.up.railway.app/x';

// A gh on the owner's computer: it logs its arguments and stdin, and answers what it's told to.
const LOCAL = join(dir, 'local-gh.mjs');
const LOG = join(dir, 'local.log');
writeFileSync(
  LOCAL,
  `import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'issue' && args[1] === 'view' && args.includes('url')) {
  process.stdout.write(JSON.stringify({ url: process.env.ITEM_URL ?? 'https://github.com/o/n/issues/5' }));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'view' && args.includes('state')) {
  process.stdout.write(JSON.stringify({ state: process.env.PR_STATE ?? 'OPEN' }));
  process.exit(0);
}
const input = args.includes('--body-file=-') ? readFileSync(0, 'utf8') : undefined;
appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ args, input }) + '\\n');
process.stdout.write(process.env.OUT ?? 'printed\\n');
process.stderr.write(process.env.ERR ?? '');
process.exit(Number(process.env.CODE ?? 0));
`,
);
/** @param {string[]} args @param {{ env?: Record<string, string>, input?: string }} [options] */
function local(args, { env = {}, input = '' } = {}) {
  writeFileSync(LOG, '');
  const out = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    input,
    env: { ...process.env, FACTORY_GH_BIN: LOCAL, FACTORY_GH_REST: '0', ...env },
  });
  const calls = readFileSync(LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  return { status: out.status, stdout: out.stdout, stderr: out.stderr, calls };
}

describe('on a computer', () => {
  test('passes the command on, and its output back', () => {
    /** @type {[string[], string[]][]} */
    const passed = [
      [
        ['issue', 'view', '5'],
        ['issue', 'view', '5'],
      ],
      [
        ['issue', 'view', '5', '--json', 'title,body', '-q', '.title'],
        ['issue', 'view', '5', '--json=title,body', '--jq=.title'],
      ],
      [
        [...REPO, 'pr', 'list', '-B', 'develop'],
        ['pr', 'list', ...REPO, '--base=develop'],
      ],
      [
        ['pr', 'diff', '5', ...REPO],
        ['pr', 'diff', '5', ...REPO],
      ],
      [
        ['pr', 'checks', '5', '--watch', '--fail-fast', '--interval', '30'],
        ['pr', 'checks', '5', '--watch', '--fail-fast', '--interval=30'],
      ],
      [
        ['run', 'view', '9', '--log-failed'],
        ['run', 'view', '9', '--log-failed'],
      ],
      [
        ['issue', 'edit', '5', '--remove-label', 'a', '--add-label', 'b', '--add-label', 'c'],
        ['issue', 'edit', '5', '--remove-label=a', '--add-label=b', '--add-label=c'],
      ],
      [
        ['issue', 'close', '5', '-r', 'completed', '-c', '- done'],
        ['issue', 'close', '5', '--reason=completed', '--comment=- done'],
      ],
      [
        ['pr', 'ready', '5', '--undo'],
        ['pr', 'ready', '5', '--undo'],
      ],
      [
        ['label', 'create', 'factory:owner-merge', '--color', 'D93F0B', '--force'],
        ['label', 'create', 'factory:owner-merge', '--color=D93F0B', '--force'],
      ],
      [
        ['label', 'list', '--json', 'name', '--limit', '200'],
        ['label', 'list', '--json=name', '--limit=200'],
      ],
    ];
    for (const [args, sent] of passed) {
      const out = local(args);
      assert.equal(out.status, 0, out.stderr);
      assert.equal(out.stdout, 'printed\n');
      assert.deepEqual(out.calls, [{ args: sent }]);
    }
  });

  test('an answer keeps its exit code, and a GitHub failure is 4', () => {
    const checks = ['pr', 'checks', '5'];
    assert.equal(local(checks, { env: { CODE: '1' } }).status, 1);
    assert.equal(local(checks, { env: { CODE: '8' } }).status, 8);
    const none = local(checks, {
      env: { CODE: '1', ERR: "no checks reported on the 'x' branch\n" },
    });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /no checks reported/);
    const down = { CODE: '1', OUT: '', ERR: 'error connecting to api.github.com\n' };
    assert.equal(local(checks, { env: down }).status, 4);
    assert.equal(local(['issue', 'view', '5'], { env: down }).status, 4);
    const watch = ['run', 'watch', '9', '--exit-status'];
    assert.equal(local(watch, { env: { CODE: '1' } }).status, 1);
    assert.equal(local(watch, { env: down }).status, 4);
  });
});

describe('what it refuses, calling nothing', () => {
  const create = ['pr', 'create', '--title', 'T', '--body', 'B'];
  /** @type {string[][]} */
  const refused = [
    [],
    ['pr', 'merge', '5'],
    ['pr', 'merge', '5', '--squash', ...REPO],
    [...REPO, 'pr', 'merge', '5'],
    ['pr', 'close', '5'],
    ['pr', 'update-branch', '5'],
    ['release', 'create', 'v1'],
    ['release', 'list'],
    ['label', 'create', 'bug', '--color', 'D93F0B'],
    ['label', 'create', '--color', 'D93F0B'],
    ['label', 'delete', 'factory:owner-merge'],
    ['api', 'repos/o/n'],
    ['workflow', 'run', 'release.yml'],
    ['run', 'rerun', '9'],
    ['run', 'cancel', '9'],
    ['run', 'delete', '9'],
    ['issue', 'delete', '5'],
    ['repo', 'delete', 'o/n'],
    ['secret', 'list'],
    ['constructor', 'x'],
    ['--version'],
    // Each way to spell a new base.
    ['pr', 'edit', '5', '--base', 'main'],
    ['pr', 'edit', '5', '--base=main'],
    ['pr', 'edit', '5', '-B', 'main'],
    ['pr', 'edit', '5', '-B=main'],
    ['pr', 'edit', '5', '-Bmain'],
    ['pr', 'edit', '--title', 'x', '-B', 'main', '5'],
    ['pr', 'edit', 'feat/x', '--title', 'x'],
    ['pr', 'edit', '--title', 'x'],
    ['pr', 'edit', '5', '6', '--title', 'x'],
    // Where a PR may go.
    create,
    [...create, '--base', 'main'],
    [...create, '--base=main', '--head', 'develop'],
    [...create, '-B', 'main', '-H', 'feat/factory/spec'],
    [...create, '-B', 'main', '-H', 'other:factory/spec'],
    [...create, '-B', 'main', '-H', 'other:factory/adopt'],
    [...create, '-B', 'main', '-H', 'factory/adopt-more'],
    [...create, '-B', 'main', '-H', 'factory/adopt\n'],
    [...create, '--base', 'feat/x', '--head', 'factory/spec'],
    [...create, '--base', 'develop', '--base', 'main'],
    [...create, '--base', 'main', '--head', 'factory/spec', '--head', 'develop'],
    [...create, '-dB', 'main'],
    [...create, '-Bmain'],
    [...create, '--base', 'develop', '--web'],
    // Comments can be deleted this way.
    ['issue', 'comment', '5', '--delete-last', '--yes'],
    ['pr', 'comment', '5', '--edit-last', '--body', 'x'],
    ['issue', 'view', '5', '--'],
    ['issue', 'view', '5', '--json'],
    ['issue', 'view', '5', '--repo', 'https://github.com/o/n'],
  ];
  for (const args of refused) {
    test(args.join(' ') || 'nothing at all', () => {
      const out = local(args);
      assert.equal(out.status, 2, out.stdout);
      assert.deepEqual(out.calls, []);
      if (args.length) assert.match(out.stderr, /allowed|needs|take|opens PRs/);
    });
  }

  test('a merged or closed PR keeps its text', () => {
    for (const PR_STATE of ['MERGED', 'CLOSED']) {
      const out = local(['pr', 'edit', '5', '--title', 'x'], { env: { PR_STATE } });
      assert.equal(out.status, 2);
      assert.match(out.stderr, /not open/);
      assert.deepEqual(out.calls, []);
    }
  });

  test('a PR given as an issue number', () => {
    const env = { ITEM_URL: 'https://github.com/o/n/pull/5' };
    for (const args of [
      ['issue', 'close', '5'],
      ['issue', 'edit', '5', '--title', 'x'],
    ]) {
      const out = local(args, { env });
      assert.equal(out.status, 2);
      assert.match(out.stderr, /#5 is a PR/);
      assert.deepEqual(out.calls, []);
    }
  });

  test('but PRs into develop, and a spec or adoption PR into main, open', () => {
    for (const where of [
      ['--base', 'develop'],
      ['-B=develop', '--draft'],
      ['--base', 'main', '--head', 'factory/spec'],
      ['--base=main', '-H', 'factory/spec-due-dates'],
      ['--base', 'main', '--head', 'factory/adopt'],
    ]) {
      assert.equal(local([...create, ...where]).status, 0, where.join(' '));
    }
  });
});

test('no Railway address goes out, however the text is given', () => {
  const file = join(dir, 'body.md');
  writeFileSync(file, `See ${URL_TEXT}`);
  const at = ['--base', 'develop'];
  for (const text of [
    ['--title', URL_TEXT, '--body', URL_TEXT],
    [`--title=${URL_TEXT}`, `--body=${URL_TEXT}`],
    ['-t', URL_TEXT, '-b', URL_TEXT],
    [`-t=${URL_TEXT}`, '--body-file', file],
    ['--title', 'x', '-F', '-'],
  ]) {
    const out = local(['pr', 'create', ...at, ...text], { input: `From stdin: ${URL_TEXT}` });
    assert.equal(out.status, 0, out.stderr);
    const sent = JSON.stringify(out.calls);
    assert.doesNotMatch(sent, /railway/i);
    assert.match(sent, /\$STAGING_URL\/x/);
  }
  assert.equal(readFileSync(file, 'utf8'), `See ${URL_TEXT}`);
  const closed = local(['issue', 'close', '5', '--comment', URL_TEXT]);
  assert.deepEqual(closed.calls[0].args.at(-1), '--comment=$STAGING_URL/x');
  assert.equal(local(['issue', 'create', '-t', 'x', '-F', join(dir, 'none.md')]).status, 2);
});

describe('in a cloud session', () => {
  /** @param {string[]} args @param {Record<string, unknown>} [answers] @param {string} [input] */
  const run = (args, answers = {}, input = '') => {
    const gh = cloud(answers);
    const out = spawnSync(process.execPath, [CLI, ...REPO, ...args], {
      encoding: 'utf8',
      input,
      env: gh.env,
    });
    return { status: out.status, stdout: out.stdout, stderr: out.stderr, writes: gh.writes() };
  };
  const plain = { assignees: [{ login: 'hopper' }], milestone: null };
  const issue = { ...recorded['/issues/53'], ...plain, comments: 1, title: 'Wrong order' };
  const pr = { ...recorded['/pulls/65'], ...plain, number: 70, title: 'Due dates' };

  test('issues and PRs read as gh prints them', () => {
    const view = run(['issue', 'view', '53'], { '/issues/53': issue });
    assert.equal(view.status, 0, view.stderr);
    assert.match(
      view.stdout,
      /^title:\tWrong order\nstate:\tCLOSED\nauthor:\tocto\nlabels:\tfactory:task, /,
    );
    assert.match(
      view.stdout,
      /\ncomments:\t1\nassignees:\thopper\nmilestone:\t\nnumber:\t53\n--\nGoal\.\n$/,
    );
    const said = run(['issue', 'view', '53', '--comments'], { '/issues/53': issue });
    assert.equal(
      said.stdout,
      'author:\tocto\nassociation:\towner\nedited:\tfalse\nstatus:\tnone\n--\nMerged into develop.\n--\n',
    );
    const draft = { ...pr, state: 'open', merged_at: null, draft: true };
    assert.match(
      run(['pr', 'view', '70'], { '/pulls/70': draft, '/pulls/70/reviews': [] }).stdout,
      /\nstate:\tDRAFT\n[\s\S]*\nurl:\thttps/,
    );
    assert.match(
      run(['pr', 'list', '-s', 'all', '-L', '1']).stdout,
      /^69\t[^\t]+\tclaude\/[^\t]+\tMERGED\t2026-\S+\n$/,
    );
    assert.match(
      run(['issue', 'list', '-s', 'all', '-L', '1']).stdout,
      /^61\tCLOSED\t[^\t]+\t.*\t2026-\S+\n$/,
    );
    const json = run(['issue', 'view', '53', '--json', 'number,title']);
    assert.equal(JSON.parse(json.stdout).number, 53);
  });

  test('a PR shows its reviews, and no hidden comment', () => {
    const comment = recorded['/issues/53/comments'][0];
    /** @param {string} login @param {string} state @param {string} body @param {string} at */
    const review = (login, state, body, at) => ({
      ...{ id: at, user: { login }, state, body, submitted_at: at, author_association: 'MEMBER' },
    });
    const answers = {
      '/pulls/70': { ...pr, requested_reviewers: [{ login: 'joan' }] },
      '/pulls/70/reviews': [
        review('ada', 'CHANGES_REQUESTED', 'PLEASE FIX', '2026-12-21T23:17:00Z'),
        review('grace', 'COMMENTED', '', '2026-12-21T23:17:30Z'),
        review('grace', 'APPROVED', '', '2026-12-21T23:19:00Z'),
      ],
      '/issues/70/comments': [
        comment,
        { ...comment, id: 2, body: 'SPAM', minimized: { reason: 'spam' } },
        { ...comment, id: 3, body: 'Later', updated_at: '2026-12-22T00:00:00Z' },
      ],
    };
    const said = run(['pr', 'view', '70', '--comments'], answers).stdout;
    assert.deepEqual(
      [...said.matchAll(/^(?:edited|status):.*|^--\n(?!author)(.+)$/gm)].map((m) => m[1] ?? m[0]),
      [
        ...['edited:\tfalse', 'status:\tchanges requested', 'PLEASE FIX'],
        ...['edited:\tfalse', 'status:\tnone', 'Merged into develop.'],
        ...['edited:\ttrue', 'status:\tnone', 'Later'],
        ...['edited:\tfalse', 'status:\tapproved'],
      ],
    );
    assert.match(
      run(['pr', 'view', '70'], answers).stdout,
      /\nreviewers:\tada \(Changes requested\), grace \(Approved\), joan \(Requested\)\n/,
    );
  });

  test('a failed or unfinished check is an answer, and keeps its exit code', () => {
    const at = `/commits/${recorded['/pulls/65'].head.sha}/check-runs`;
    const [first, ...rest] = recorded[at].check_runs;
    const checks = (/** @type {object} */ change) =>
      run(['pr', 'checks', '65'], {
        [at]: { ...recorded[at], check_runs: [{ ...first, ...change }, ...rest] },
      });
    const failed = checks({ conclusion: 'failure' });
    assert.deepEqual([failed.status, failed.stderr], [1, '']);
    assert.match(failed.stdout, /^ci\tfail\t/m);
    assert.equal(checks({ status: 'in_progress', conclusion: null }).status, 8);
    for (const command of ['view', 'watch']) {
      const args = ['run', command, '9', '--exit-status'];
      const red = run(args, { run: { status: 1, stdout: 'X ci\n' } });
      assert.deepEqual([red.status, red.stdout, red.stderr], [1, 'X ci\n', '']);
      const down = { status: 1, stdout: '', stderr: 'error connecting to api.github.com\n' };
      assert.equal(run(args, { run: down }).status, 4);
    }
  });

  test('a PR given as an issue number stays as it is', () => {
    const asIssue = {
      '/issues/65': { ...issue, html_url: 'https://github.com/octo/todo-app/pull/65' },
    };
    for (const args of [
      ['issue', 'close', '65'],
      ['issue', 'edit', '65', '--title', 'x'],
    ]) {
      const out = run(args, asIssue);
      assert.equal(out.status, 2, out.stderr);
      assert.deepEqual(out.writes, []);
    }
  });

  test('changes go through REST, with their text cleaned', () => {
    const open = { ...pr, state: 'open', merged_at: null };
    const edit = run(
      ['pr', 'edit', '70', '--body-file', '-'],
      { '/pulls/70': open, 'PATCH /pulls/70': open },
      `See ${URL_TEXT}`,
    );
    assert.equal(edit.status, 0, edit.stderr);
    assert.deepEqual(edit.writes, [['PATCH /pulls/70', { body: 'See $STAGING_URL/x' }]]);
    const merged = run(['pr', 'edit', '70', '--title', 'x'], { '/pulls/70': pr });
    assert.equal(merged.status, 2);
    assert.deepEqual(merged.writes, []);
  });

  test('a GitHub failure is 4, and what only gh itself can do is 2', () => {
    assert.equal(run(['issue', 'view', '999']).status, 4);
    const jq = run(['issue', 'view', '53', '--json', 'labels', '--jq', '.labels[].name']);
    assert.equal(jq.status, 2);
    assert.match(jq.stderr, /--jq '\.labels\[\]\.name' .*cloud session/);
  });
});

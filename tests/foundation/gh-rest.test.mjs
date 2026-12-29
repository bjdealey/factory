// @ts-check
// GitHub reads in a cloud session (R1). answers.json holds real REST answers with names replaced.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  GitHubUnavailableError,
  NotReadableHereError,
  UnsupportedGhError,
  ghJson,
  ghRun,
  ghStatus,
  ghSucceeds,
} from '../../plugins/factory/bin/lib/gh.mjs';
import { closedIssues, usesRest } from '../../plugins/factory/bin/lib/gh-rest.mjs';

const fixture = (/** @type {string} */ name) =>
  fileURLToPath(new URL(`../fixtures/gh-rest/${name}`, import.meta.url));
const recorded = JSON.parse(readFileSync(fixture('answers.json'), 'utf8'));
const dir = mkdtempSync(join(tmpdir(), 'factory-gh-rest-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const REPO = ['--repo', 'octo/todo-app'];
const PROXY_403 = {
  status: 403,
  body: {
    message: 'Access to this GitHub Actions path is not permitted through this proxy.',
    documentation_url: 'https://docs.anthropic.com/en/docs/claude-code/github-actions',
  },
};
const GITHUB_403 = {
  status: 403,
  body: {
    message: 'Resource not accessible by integration',
    documentation_url: 'https://docs.github.com',
  },
};

let count = 0;
/** A cloud session whose GitHub gives these answers on top of the recorded ones. */
function cloud(/** @type {Record<string, unknown>} */ answers = {}) {
  count += 1;
  const file = join(dir, `answers-${count}.json`);
  const log = join(dir, `log-${count}.txt`);
  writeFileSync(file, JSON.stringify(answers));
  writeFileSync(log, '');
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...process.env,
    GH_REPO: '',
    FACTORY_GH_BIN: fixture('stub.mjs'),
    FACTORY_GH_REST: '1',
    FACTORY_GH_ANSWERS: file,
    FACTORY_GH_LOG: log,
  };
  const calls = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return { env, calls, json: (/** @type {string[]} */ ...args) => ghJson(args, { env }) };
}

const pr = (/** @type {object} */ changes) => ({ ...recorded['/pulls'][0], ...changes });
const issue = (/** @type {object} */ changes) => ({ ...recorded['/issues/53'], ...changes });
const named = (/** @type {string[]} */ ...names) =>
  names.map((name) => ({ node_id: name, name, color: 'fff', description: null }));

describe('which way a call goes', () => {
  test('REST in a cloud session only, and FACTORY_GH_REST decides over it', () => {
    assert.equal(usesRest({}), false);
    assert.equal(usesRest({ CLAUDE_CODE_REMOTE: 'false' }), false);
    assert.equal(usesRest({ CLAUDE_CODE_REMOTE: 'true' }), true);
    assert.equal(usesRest({ CLAUDE_CODE_REMOTE: 'true', FACTORY_GH_REST: '0' }), false);
    assert.equal(usesRest({ FACTORY_GH_REST: '1' }), true);
    assert.equal(usesRest({ CLAUDE_CODE_REMOTE: 'true', FACTORY_GH_BIN: 'stub.mjs' }), false);
  });

  test('elsewhere gh gets the same arguments as before', () => {
    const { env, calls } = cloud();
    const args = ['pr', 'view', '65', ...REPO, '--json', 'state'];
    assert.throws(
      () => ghJson(args, { env: { ...env, FACTORY_GH_REST: '0' } }),
      GitHubUnavailableError,
    );
    assert.deepEqual(calls(), [args]);
  });

  test('api, run list, run view and pr diff go through as they are', () => {
    const { env, calls } = cloud();
    const passed = [
      ['run', 'list', '--limit', '1', '--json', 'status'],
      ['run', 'view', '5', '--log-failed'],
      ['pr', 'diff', '5'],
    ];
    for (const args of passed) assert.equal(ghRun(args, { env }), `real gh: ${args.join(' ')}\n`);
    assert.equal(ghJson(['api', 'repos/octo/todo-app/pulls/65'], { env }).number, 65);
    assert.deepEqual(calls().slice(0, 3), passed);
  });

  test("without --repo, the repo is the checkout's origin", () => {
    for (const [i, url] of [
      'https://github.com/octo/todo-app.git',
      'git@github.com:octo/todo-app.git',
      'http://local_proxy@127.0.0.1:4000/git/octo/todo-app',
    ].entries()) {
      const { env, calls } = cloud();
      const cwd = join(dir, `checkout-${i}`);
      execFileSync('git', ['init', '--quiet', cwd]);
      execFileSync('git', ['remote', 'add', 'origin', url], { cwd });
      assert.equal(ghJson(['repo', 'view', '--json', 'name'], { cwd, env }).name, 'todo-app');
      assert.deepEqual(calls(), [['api', 'repos/octo/todo-app']]);
    }
    const bare = join(dir, 'no-origin');
    execFileSync('git', ['init', '--quiet', bare]);
    assert.throws(
      () => ghJson(['repo', 'view', '--json', 'name'], { cwd: bare, env: cloud().env }),
      /no git remote called origin/,
    );
  });
});

describe('the shapes gh prints', () => {
  test('pr view', () => {
    const { json } = cloud({
      '/issues/62/comments': [
        {
          node_id: 'IC_1',
          user: { login: 'hopper' },
          author_association: 'NONE',
          body: 'hi',
          created_at: '2026-12-22T00:10:00Z',
          html_url: 'https://github.com/octo/todo-app/pull/62#issuecomment-1',
          minimized: { reason: 'spam' },
          id: 1,
        },
        { ...recorded['/issues/53/comments'][0], user: { login: 'helper[bot]' } },
      ],
      '/pulls/62/reviews': [
        {
          id: 2,
          node_id: 'PRR_1',
          user: null,
          author_association: 'COLLABORATOR',
          body: '',
          submitted_at: '2026-12-22T00:11:00Z',
          state: 'CHANGES_REQUESTED',
          commit_id: 'abc',
        },
      ],
    });
    const view = json(
      'pr',
      'view',
      '62',
      ...REPO,
      '--json',
      'number,url,state,isDraft,mergedAt,mergeCommit,baseRefName,headRefName,headRefOid,labels,files,comments,reviews',
    );
    assert.equal(view.number, 62);
    assert.equal(view.url, 'https://github.com/octo/todo-app/pull/62');
    assert.equal(view.state, 'MERGED');
    assert.equal(view.isDraft, false);
    assert.equal(view.mergedAt, '2026-12-22T00:04:20Z');
    assert.deepEqual(view.mergeCommit, { oid: recorded['/pulls/62'].merge_commit_sha });
    assert.equal(view.baseRefName, 'main');
    assert.equal(view.headRefName, 'claude/fix-61-invalid-since');
    assert.match(view.headRefOid, /^[0-9a-f]{40}$/);
    assert.deepEqual(Object.keys(view.labels[0]).sort(), ['color', 'description', 'id', 'name']);
    assert.match(view.labels[0].id, /^LA_/);
    assert.deepEqual(view.files[0], { path: 'CHANGELOG.md', additions: 6, deletions: 0 });
    assert.deepEqual(view.comments[0], {
      id: 'IC_1',
      author: { login: 'hopper' },
      authorAssociation: 'NONE',
      body: 'hi',
      createdAt: '2026-12-22T00:10:00Z',
      isMinimized: true,
      url: 'https://github.com/octo/todo-app/pull/62#issuecomment-1',
    });
    assert.equal(view.comments[1].isMinimized, false);
    assert.equal(view.comments[1].author.login, 'helper');
    assert.equal(view.reviews[0].state, 'CHANGES_REQUESTED');
    assert.equal(view.reviews[0].author.login, 'ghost');
    assert.equal(view.reviews[0].submittedAt, '2026-12-22T00:11:00Z');
  });

  test("an open PR's trial merge isn't a merge commit, and unknown isn't mergeable", () => {
    const open = { state: 'open', merged_at: null, merge_commit_sha: 'trial' };
    const view = (/** @type {boolean | null} */ mergeable) =>
      cloud({ '/pulls/7': { ...recorded['/pulls/65'], ...open, mergeable } }).json(
        ...['pr', 'view', '7', ...REPO, '--json', 'state,mergeCommit,mergeable'],
      );
    assert.deepEqual(view(true), { state: 'OPEN', mergeCommit: null, mergeable: 'MERGEABLE' });
    assert.equal(view(false).mergeable, 'CONFLICTING');
    assert.equal(view(null).mergeable, 'UNKNOWN');
  });

  test('pr list filters by state, base, head and every label', () => {
    const { json } = cloud({
      '/pulls': [
        pr({ id: 1, number: 1, state: 'open', merged_at: null, labels: named('a', 'b') }),
        pr({ id: 2, number: 2, state: 'closed', merged_at: null, labels: named('a') }),
        pr({ id: 3, number: 3, state: 'closed', labels: named('a', 'b') }),
        pr({ id: 4, number: 4, state: 'open', merged_at: null, labels: [], base: { ref: 'main' } }),
      ],
    });
    const list = (/** @type {string[]} */ ...flags) =>
      json('pr', 'list', ...REPO, '--json', 'number,state', ...flags).map(
        (/** @type {any} */ p) => `${p.number} ${p.state}`,
      );
    assert.deepEqual(list(), ['1 OPEN', '4 OPEN']);
    assert.deepEqual(list('--state', 'all'), ['1 OPEN', '2 CLOSED', '3 MERGED', '4 OPEN']);
    assert.deepEqual(list('--state', 'closed'), ['2 CLOSED', '3 MERGED']);
    assert.deepEqual(list('--state=merged'), ['3 MERGED']);
    assert.deepEqual(list('--state', 'all', '--label', 'a', '--label', 'b'), [
      '1 OPEN',
      '3 MERGED',
    ]);
    assert.deepEqual(list('-s', 'all', '-l', 'a,b', '-L', '1'), ['1 OPEN']);
    assert.deepEqual(list('--base', 'main'), ['4 OPEN']);
    assert.deepEqual(list('--head', 'nobody'), []);
  });

  test('pr checks gives the newest run of each check, and says when there are none', () => {
    const { env, json } = cloud();
    const checks = json('pr', 'checks', '65', ...REPO, '--json', 'name,bucket,link,workflow,event');
    assert.deepEqual(
      checks.map((/** @type {any} */ c) => `${c.name} ${c.bucket} ${c.event}`).sort(),
      ['ci pass pull_request', 'ci pass push', 'sentry-release pass push'],
    );
    assert.match(checks[0].link, /^https:\/\/github\.com\/octo\/todo-app\/actions\/runs\//);

    const sha = recorded['/pulls/65'].head.sha;
    const run = recorded[`/commits/${sha}/check-runs`].check_runs[0];
    const bucketOf = (/** @type {object[]} */ runs, /** @type {object[]} */ statuses = []) =>
      cloud({
        [`/commits/${sha}/check-runs`]: { total_count: runs.length, check_runs: runs },
        [`/commits/${sha}/status`]: { total_count: statuses.length, statuses },
      })
        .json('pr', 'checks', '65', ...REPO, '--json', 'bucket')
        .map((/** @type {any} */ c) => c.bucket);
    assert.deepEqual(bucketOf([{ ...run, status: 'in_progress', conclusion: null }]), ['pending']);
    assert.deepEqual(bucketOf([{ ...run, conclusion: 'timed_out' }]), ['fail']);
    assert.deepEqual(bucketOf([{ ...run, conclusion: 'skipped' }]), ['skipping']);
    assert.deepEqual(bucketOf([{ ...run, conclusion: 'cancelled' }]), ['cancel']);
    // A re-run of the same check replaces the failed one, in either order.
    const failed = { ...run, id: run.id - 1, conclusion: 'failure' };
    assert.deepEqual(bucketOf([failed, run]), ['pass']);
    assert.deepEqual(bucketOf([run, failed]), ['pass']);
    // Two workflows whose runs share a title (run-name) and a job name stay apart.
    const suite = recorded['/actions/runs'].workflow_runs.find(
      (/** @type {any} */ w) => w.check_suite_id === run.check_suite.id,
    );
    const twice = cloud({
      [`/commits/${sha}/check-runs`]: {
        total_count: 2,
        check_runs: [run, { ...failed, check_suite: { id: 2 } }],
      },
      '/actions/runs': {
        total_count: 2,
        workflow_runs: [
          { ...suite, name: 'My PR', workflow_id: 1 },
          { ...suite, name: 'My PR', workflow_id: 2, check_suite_id: 2 },
        ],
      },
      '/actions/workflows': {
        total_count: 2,
        workflows: [
          { id: 1, name: 'CI' },
          { id: 2, name: 'Lint' },
        ],
      },
    }).json('pr', 'checks', '65', ...REPO, '--json', 'workflow,bucket');
    assert.deepEqual(twice, [
      { workflow: 'CI', bucket: 'pass' },
      { workflow: 'Lint', bucket: 'fail' },
    ]);
    const status = { context: 'deploy', state: 'failure', target_url: null };
    assert.deepEqual(bucketOf([run], [status]), ['pass', 'fail']);

    const none = cloud({
      [`/commits/${sha}/check-runs`]: { total_count: 0, check_runs: [] },
    });
    const out = ghStatus(['pr', 'checks', '65', ...REPO, '--json', 'name'], { env: none.env });
    assert.equal(out.status, 1);
    assert.match(out.stderr, /^no checks reported on the 'develop' branch/);
    const ok = ghStatus(['pr', 'checks', '65', ...REPO, '--json', 'name'], { env });
    assert.equal(ok.status, 0);
    assert.equal(JSON.parse(ok.stdout).length, 3);
  });

  test('issue view and issue list, without pull requests', () => {
    const { json } = cloud();
    const list = json(
      ...['issue', 'list', ...REPO, '--state', 'all', '--limit', '50'],
      ...['--json', 'number,state,stateReason,createdAt,closedAt,labels'],
    );
    assert.deepEqual(
      list.map((/** @type {any} */ i) => i.number),
      [61, 53, 52, 51, 3],
    );
    assert.deepEqual(
      { ...list[1], labels: list[1].labels.length },
      {
        number: 53,
        state: 'CLOSED',
        stateReason: 'COMPLETED',
        createdAt: '2026-12-21T23:10:38Z',
        closedAt: '2026-12-21T23:18:01Z',
        labels: 4,
      },
    );
    const view = json('issue', 'view', '53', ...REPO, '--json', 'title,body,comments,stateReason');
    assert.equal(view.comments[0].authorAssociation, 'OWNER');
    assert.match(view.comments[0].id, /^IC_/);
    const open = cloud({ '/issues/9': issue({ state: 'open', state_reason: null, body: null }) });
    assert.deepEqual(open.json('issue', 'view', '9', ...REPO, '--json', 'state,stateReason,body'), {
      state: 'OPEN',
      stateReason: '',
      body: '',
    });
  });

  test('an issue names the merged and open PRs that close it, and no closed one', () => {
    const { json } = cloud({
      '/pulls': [
        pr({ id: 1, number: 54, state: 'closed', merged_at: null, body: 'Closes #53' }),
        pr({ id: 2, number: 55, state: 'closed', body: 'Closes #53' }),
        pr({ id: 3, number: 56, state: 'open', merged_at: null, body: 'fixes: #53, resolves #51' }),
      ],
    });
    const list = json(
      ...['issue', 'list', ...REPO, '--state', 'all', '--label', 'factory:task'],
      ...['--json', 'number,closedByPullRequestsReferences'],
    );
    const closers = Object.fromEntries(
      list.map((/** @type {any} */ i) => [
        i.number,
        i.closedByPullRequestsReferences.map((/** @type {any} */ p) => p.number),
      ]),
    );
    assert.deepEqual(closers, { 53: [55, 56], 52: [], 51: [56] });
    const [one] = json(
      ...['issue', 'list', ...REPO, '--state', 'all', '--label', 'factory:task', '--limit', '1'],
      ...['--json', 'closedByPullRequestsReferences'],
    ).map((/** @type {any} */ i) => i.closedByPullRequestsReferences[0]);
    assert.deepEqual(Object.keys(one).sort(), ['id', 'number', 'repository', 'url']);
    assert.equal(one.repository.name, 'todo-app');
    assert.equal(one.repository.owner.login, 'octo');
  });

  test('which issues a PR body closes', () => {
    const closes = (/** @type {string | null} */ body) => [...closedIssues(body, 'octo/todo-app')];
    assert.deepEqual(closes('Closes #1\nFIXED: #2, resolve #3.'), [1, 2, 3]);
    assert.deepEqual(closes('closes octo/todo-app#4 closes other/repo#5'), [4]);
    assert.deepEqual(closes('Fixes https://github.com/Octo/todo-app/issues/6'), [6]);
    assert.deepEqual(closes('see #1, encloses #2, closes#3, closes 4'), []);
    assert.deepEqual(closes('`closes #1` <!-- closes #2 -->\n```\ncloses #3\n```\ncloses #4'), [4]);
    assert.deepEqual(closes('Closes GH-5'), [5]);
    assert.deepEqual(closes('Write `<!--` first.\n\nCloses #6'), [6]);
    assert.deepEqual(closes('A stray ` here.\r\n\r\nCloses #7\r\n\r\nand ` there'), [7]);
    assert.deepEqual(closes('``a ` closes #8`` closes #9'), [9]);
    assert.deepEqual(closes(null), []);
  });

  test('repo view, releases, variables and secrets', () => {
    const { env, json } = cloud({
      '/actions/variables/STAGING_URL': { name: 'STAGING_URL', value: 'https://staging.example' },
      '/actions/secrets': { total_count: 1, secrets: [{ name: 'TOKEN', updated_at: 'x' }] },
    });
    assert.deepEqual(json('repo', 'view', ...REPO, '--json', 'nameWithOwner,name,visibility'), {
      nameWithOwner: 'octo/todo-app',
      name: 'todo-app',
      visibility: 'PUBLIC',
    });
    assert.equal(
      ghRun(['repo', 'view', 'octo/todo-app', '--json', 'url', '--jq', '.url'], { env }),
      'https://github.com/octo/todo-app\n',
    );
    assert.deepEqual(
      json('release', 'list', ...REPO, '--limit', '2', '--json', 'tagName,isLatest,isDraft'),
      [
        { tagName: 'v0.1.4', isLatest: true, isDraft: false },
        { tagName: 'v0.1.3', isLatest: false, isDraft: false },
      ],
    );
    assert.deepEqual(json('release', 'view', 'v0.1.4', ...REPO, '--json', 'publishedAt'), {
      publishedAt: '2026-12-29T16:55:37Z',
    });
    assert.equal(
      ghRun(['variable', 'get', 'STAGING_URL', ...REPO], { env }),
      'https://staging.example\n',
    );
    assert.deepEqual(json('secret', 'list', ...REPO, '--json', 'name'), [{ name: 'TOKEN' }]);
    const empty = cloud({ '/releases': [] });
    assert.deepEqual(empty.json('release', 'list', ...REPO, '--json', 'tagName,isLatest'), []);
  });
});

describe('long lists', () => {
  const many = Array.from({ length: 250 }, (_, i) =>
    issue({
      id: i,
      number: 1000 - i,
      labels: named('factory:task'),
      ...(i % 2 ? { pull_request: {} } : {}),
    }),
  );
  const list = (/** @type {ReturnType<typeof cloud>} */ gh, /** @type {string} */ limit) =>
    gh.json('issue', 'list', ...REPO, '--state', 'all', '--limit', limit, '--json', 'number');

  test('pages are read up to the limit, counting only what passes the filter', () => {
    const gh = cloud({ '/issues': many });
    assert.equal(list(gh, '1000').length, 125);
    assert.equal(gh.calls().length, 3);
    const some = cloud({ '/issues': many });
    const found = list(some, '60');
    assert.equal(found.length, 60);
    assert.equal(found.at(-1).number, 1000 - 118);
    assert.equal(some.calls().length, 2);
  });

  test('an item pushed onto the next page while reading is listed once', () => {
    // Page 2 starts with the two issues page 1 ended with.
    const gh = cloud({ '/issues': [...many.slice(0, 100), ...many.slice(98, 150)] });
    assert.equal(list(gh, '1000').length, 75);
  });

  test('a page that fails, fails the call', () => {
    const gh = cloud({ '/issues': many, '/issues#2': { status: 502, body: { message: 'Bad' } } });
    assert.throws(() => list(gh, '1000'), /HTTP 502/);
  });

  test('settings come 30 at a time, and a short list is an error', () => {
    const variables = Array.from({ length: 65 }, (_, i) => ({ name: `V${i}`, value: 'x' }));
    const gh = cloud({ '/actions/variables': { total_count: 65, variables } });
    assert.equal(gh.json('variable', 'list', ...REPO, '--json', 'name').length, 65);
    const short = cloud({ '/actions/variables': { total_count: 70, variables } });
    assert.throws(
      () => short.json('variable', 'list', ...REPO, '--json', 'name'),
      /returned 65 of 70 variables/,
    );
  });

  test('two files with the same content are both listed', () => {
    const [file] = recorded['/pulls/62/files'];
    const gh = cloud({
      '/pulls/62': { ...recorded['/pulls/62'], changed_files: 2 },
      '/pulls/62/files': [file, { ...file, filename: 'copy.md' }],
    });
    const { files } = gh.json('pr', 'view', '62', ...REPO, '--json', 'files');
    assert.deepEqual(
      files.map((/** @type {any} */ f) => f.path),
      [file.filename, 'copy.md'],
    );
  });

  test("a PR with more files than GitHub lists isn't answered", () => {
    const gh = cloud({ '/pulls/62': { ...recorded['/pulls/62'], changed_files: 3001 } });
    assert.throws(() => gh.json('pr', 'view', '62', ...REPO, '--json', 'files'), /3001 files/);
  });
});

describe('what it refuses', () => {
  test('an unknown command, flag, field, filter or value is named, and nothing is called', () => {
    /** @type {[string[], RegExp][]} */
    const refused = [
      [['issue', 'transfer', '5'], /`gh issue transfer`/],
      [['constructor', 'x'], /`gh constructor x`/],
      [['pr', 'view', '5', '--json', 'state,statusCheckRollup'], /`statusCheckRollup`/],
      [['pr', 'view', '5', '--json', 'constructor'], /`constructor`/],
      [['pr', 'list', '--json', 'number,files'], /`files`/],
      [['pr', 'list', '--search', 'x', '--json', 'number'], /`--search`/],
      [['pr', 'list', '--draft', '--json', 'number'], /`--draft`/],
      [['pr', 'list', '--state', 'odd', '--json', 'number'], /--state odd/],
      [['pr', 'view', 'some-branch', '--json', 'number'], /without a number/],
      [['pr', 'view', '5'], /without --json/],
      [['variable', 'get'], /without a name/],
      [['repo', 'view', '--json', 'name', '--jq', '.name | length'], /--jq/],
    ];
    for (const [args, message] of refused) {
      const { env, calls } = cloud();
      const all = [...args, ...REPO];
      for (const run of [ghJson, ghRun, ghStatus]) {
        assert.throws(
          () => run(all, { env }),
          (err) => err instanceof UnsupportedGhError && message.test(err.message),
          args.join(' '),
        );
      }
      assert.match(ghSucceeds(all, { env }).detail, message);
      if (!/--jq/.test(message.source)) assert.deepEqual(calls(), []);
    }
    assert.ok(new UnsupportedGhError('x') instanceof GitHubUnavailableError);
  });

  test("the proxy's 403 is its own error, also for gh api, and GitHub's isn't", () => {
    const { env } = cloud({
      '/actions/secrets': PROXY_403,
      '/actions/variables': GITHUB_403,
      '/environments/production': PROXY_403,
      '/rulesets': GITHUB_403,
    });
    const here = (/** @type {unknown} */ err) =>
      err instanceof NotReadableHereError && err instanceof GitHubUnavailableError;
    const other = (/** @type {unknown} */ err) =>
      err instanceof GitHubUnavailableError && !(err instanceof NotReadableHereError);
    for (const message of [
      'GitHub access to this repository is not enabled for this session. Use add_repo.',
      'This GitHub API path is not available: sessions are bound to their configured repositories.',
      'GitHub GraphQL is not available from Claude Code sessions; use the REST API.',
    ]) {
      const refusing = cloud({ '/labels': { status: 403, body: { message } } });
      assert.throws(() => refusing.json('api', 'repos/octo/todo-app/labels'), here, message);
    }
    const secrets = ['secret', 'list', ...REPO, '--json', 'name'];
    for (const run of [ghJson, ghRun, ghStatus]) assert.throws(() => run(secrets, { env }), here);
    assert.equal(ghSucceeds(secrets, { env }).ok, false);
    const api = (/** @type {string} */ path) => () =>
      ghJson(['api', `repos/octo/todo-app/${path}`], { env });
    assert.throws(api('environments/production'), here);
    assert.throws(api('rulesets'), other);
    assert.throws(api('nothing'), (err) => other(err) && /HTTP 404/.test(String(err)));
    assert.throws(() => ghJson(['variable', 'list', ...REPO, '--json', 'name'], { env }), other);
  });
});

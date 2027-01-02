// @ts-check
// Changing GitHub from a cloud session (R1), and that every GitHub command in scripts/ works there.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultExec } from '../../plugins/factory/scripts/lib/checklist.mjs';
import { ALLOWED } from '../../plugins/factory/scripts/gh.mjs';
import { UnsupportedGhError, restGh } from '../../plugins/factory/scripts/lib/gh-rest.mjs';
import { ghRun, ghStatus, ghSucceeds } from '../../plugins/factory/scripts/lib/gh.mjs';
import { cloud, dir, recorded, removeClouds } from '../fixtures/gh-rest/cloud.mjs';

after(removeClouds);

const BIN = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
const REPO = ['--repo', 'octo/todo-app'];
const PR_URL = 'https://github.com/octo/todo-app/pull/70';
const ISSUE_URL = 'https://github.com/octo/todo-app/issues/71';
const LABELS = { '/labels/factory%3Atask': {}, '/labels/risk%3Alow': {}, '/labels/web': {} };
const label = (/** @type {string} */ name) => ({
  node_id: name,
  name,
  color: 'f',
  description: '',
});
const open = {
  ...recorded['/pulls/65'],
  ...{ number: 70, state: 'open', merged_at: null, draft: false, html_url: PR_URL },
  labels: [label('web')],
};
const issue = {
  ...recorded['/issues/53'],
  ...{ number: 71, state: 'open', html_url: ISSUE_URL, labels: [label('web')] },
};
const REFUSED = { status: 422, body: { message: 'Validation Failed' } };

describe('pull requests', () => {
  test('pr create opens it, labels it and prints its address', () => {
    const { env, writes } = cloud({ ...LABELS, 'POST /pulls': open, 'POST /issues/70/labels': [] });
    const out = ghRun(
      [
        ...['pr', 'create', ...REPO, '--base', 'develop', '--head', 'feat/x', '--title', 'A title'],
        ...['--body-file', '-', '--label', 'risk:low', '--label', 'web'],
      ],
      { env, input: 'See https://app-staging-1a2b.up.railway.app/x' },
    );
    assert.equal(out, `${PR_URL}\n`);
    assert.deepEqual(writes(), [
      [
        'POST /pulls',
        {
          title: 'A title',
          body: 'See $STAGING_URL/x',
          head: 'feat/x',
          base: 'develop',
          draft: false,
        },
      ],
      ['POST /issues/70/labels', { labels: ['risk:low', 'web'] }],
    ]);
  });

  test('without --head and --base it uses the current and the default branch', () => {
    const cwd = join(dir, 'checkout');
    execFileSync('git', ['init', '--quiet', '-b', 'feat/here', cwd]);
    writeFileSync(join(cwd, 'body.md'), 'From a file');
    const { env, writes } = cloud({ 'POST /pulls': open });
    const args = ['pr', 'create', ...REPO, '-t', 'T', '-F', 'body.md', '--draft'];
    ghRun(args, { env, cwd });
    const [[, sent]] = writes();
    assert.deepEqual(sent, {
      title: 'T',
      body: 'From a file',
      head: 'feat/here',
      base: recorded[''].default_branch,
      draft: true,
    });
  });

  test("a label the repo doesn't have stops it before anything is made", () => {
    const { env, writes } = cloud({ 'POST /pulls': open });
    const args = ['pr', 'create', ...REPO, '-t', 'T', '-b', 'B', '-H', 'x', '-l', 'typo'];
    assert.throws(() => ghRun(args, { env }), /label 'typo' not found/);
    assert.deepEqual(writes(), []);
  });

  test('a PR that opened but got no label is an error naming the PR', () => {
    const { env } = cloud({ ...LABELS, 'POST /pulls': open, 'POST /issues/70/labels': REFUSED });
    const args = ['pr', 'create', ...REPO, '-t', 'T', '-b', 'B', '-H', 'x', '-l', 'web'];
    assert.throws(() => ghRun(args, { env }), /opened https:.*pull\/70 but couldn't label it.*422/);
  });

  test('pr edit changes only what it was given', () => {
    const { env, writes } = cloud({
      ...LABELS,
      '/pulls/70': open,
      'PATCH /pulls/70': open,
      'POST /issues/70/labels': [],
      'DELETE /issues/70/labels/web': [],
    });
    const run = (/** @type {string[]} */ ...args) =>
      ghRun(['pr', 'edit', '70', ...REPO, ...args], { env });
    assert.equal(run('--title', 'New'), `${PR_URL}\n`);
    run('--add-label', 'risk:low,web', '--remove-label', 'web', '--remove-label', 'risk:low');
    assert.deepEqual(writes(), [
      ['PATCH /pulls/70', { title: 'New' }],
      ['POST /issues/70/labels', { labels: ['risk:low', 'web'] }],
      ['DELETE /issues/70/labels/web'],
    ]);
    assert.throws(() => run(), /without a change/);
    assert.throws(() => run('--base', 'main'), /`--base`/);
    assert.throws(() => run('--add-label', 'typo'), /label 'typo' not found/);
  });

  test('pr ready uses the session route and reads the state back', () => {
    const draft = { ...open, draft: true };
    const ready = cloud({
      '/pulls/70': draft,
      '/pulls/70@2': open,
      'POST /pulls/70/ccr/ready_for_review': null,
    });
    assert.equal(ghRun(['pr', 'ready', '70', ...REPO], { env: ready.env }), '');
    assert.deepEqual(ready.writes(), [['POST /pulls/70/ccr/ready_for_review']]);

    const undo = cloud({
      '/pulls/70': open,
      '/pulls/70@2': draft,
      'POST /pulls/70/ccr/convert_to_draft': null,
    });
    ghRun(['pr', 'ready', '70', ...REPO, '--undo'], { env: undo.env });
    assert.deepEqual(undo.writes(), [['POST /pulls/70/ccr/convert_to_draft']]);

    const already = cloud({ '/pulls/70': open });
    ghRun(['pr', 'ready', '70', ...REPO], { env: already.env });
    assert.deepEqual(already.writes(), []);
  });

  test("pr ready fails when the state didn't change, whatever the route said", () => {
    const draft = { ...open, draft: true };
    const ignored = cloud({
      '/pulls/70': draft,
      'POST /pulls/70/ccr/ready_for_review': null,
    });
    const args = ['pr', 'ready', '70', ...REPO];
    assert.throws(
      () => ghRun(args, { env: ignored.env }),
      /`gh pr ready` didn't make PR #70 ready for review: GitHub still shows it/,
    );
    const missing = cloud({ '/pulls/70': draft });
    assert.throws(() => ghRun(args, { env: missing.env }), /didn't make PR #70 .*HTTP 404/);
    const closed = cloud({ '/pulls/70': { ...draft, state: 'closed' } });
    assert.throws(() => ghRun(args, { env: closed.env }), /isn't open/);
  });

  test('pr checks prints rows, waits when asked, and exits as gh does', () => {
    const sha = open.head.sha;
    const run = recorded[`/commits/${sha}/check-runs`].check_runs[0];
    const checks = (/** @type {object[]} */ ...changes) => ({
      total_count: changes.length,
      check_runs: changes.map((c, i) => ({ ...run, name: `c${i}`, id: i + 1, ...c })),
    });
    const path = `/commits/${sha}/check-runs`;
    const pending = { status: 'in_progress', conclusion: null, completed_at: null };
    const failed = { conclusion: 'failure' };
    const read = (
      /** @type {Record<string, unknown>} */ answers,
      /** @type {string[]} */ ...flags
    ) =>
      ghStatus(['pr', 'checks', '70', ...REPO, ...flags], {
        env: cloud({ '/pulls/70': open, ...answers }).env,
      });

    const passed = read({ [path]: checks({}) });
    assert.equal(passed.status, 0);
    assert.match(passed.stdout, /^c0\tpass\t\S+\thttps:\S+\t.*\n$/);
    assert.equal(read({ [path]: checks({}, pending) }).status, 8);
    const red = read({ [path]: checks(failed, pending) });
    assert.equal(red.status, 1);
    assert.match(red.stdout, /c0\tfail/);

    const cancelled = { conclusion: 'cancelled' };
    const stopped = read({ [path]: checks({}, cancelled, pending) });
    assert.equal(stopped.status, 1);
    assert.match(stopped.stdout, /c1\tfail/);
    const long = { started_at: '2026-12-29T10:00:00Z', completed_at: '2026-12-29T11:02:03Z' };
    assert.match(read({ [path]: checks(long) }).stdout, /\t1h2m3s\t/);

    const watch = ['--watch', '--interval', '0.01'];
    const later = { [path]: checks({}, pending), [`${path}@2`]: checks({}, {}) };
    assert.equal(read(later, ...watch).status, 0);
    const fast = read({ [path]: checks(failed, pending) }, ...watch, '--fail-fast');
    assert.equal(fast.status, 1);
    assert.match(fast.stdout, /c1\tpending/);
  });
});

describe('issues and workflows', () => {
  test('label list prints the names, and as many as asked for', () => {
    const { env } = cloud({
      '/labels': ['bug', 'factory:spec', 'web'].map((name, id) => ({
        ...{ id, name, color: 'ededed', description: null },
      })),
    });
    const args = ['label', 'list', ...REPO, '--json', 'name', '--limit'];
    const names = (/** @type {string} */ limit) =>
      JSON.parse(ghRun([...args, limit], { env })).map((/** @type {any} */ l) => l.name);
    assert.deepEqual(names('200'), ['bug', 'factory:spec', 'web']);
    assert.deepEqual(names('2'), ['bug', 'factory:spec']);
  });

  test('label create makes one, and with --force updates one that exists', () => {
    const args = ['label', 'create', 'area:web', '--color', 'BFD4F2', '--description', 'apps/web'];
    const made = cloud({ 'POST /labels': {} });
    assert.equal(ghRun([...args, '--force', ...REPO], { env: made.env }), '');
    const sent = { color: 'BFD4F2', description: 'apps/web' };
    assert.deepEqual(made.writes(), [['POST /labels', { name: 'area:web', ...sent }]]);
    const there = { 'POST /labels': REFUSED, 'PATCH /labels/area%3Aweb': {} };
    const again = cloud(there);
    ghRun([...args, '--force', ...REPO], { env: again.env });
    assert.deepEqual(again.writes().at(-1), ['PATCH /labels/area%3Aweb', sent]);
    const plain = cloud(there);
    assert.throws(() => ghRun([...args, ...REPO], { env: plain.env }), /failed/);
    assert.equal(plain.writes().length, 1);
  });

  test('issue create sends its labels with it, and notices when GitHub drops them', () => {
    const args = ['issue', 'create', ...REPO, '--title', 'T', '--body', 'B', '--label', 'web'];
    const made = cloud({ ...LABELS, 'POST /issues': issue });
    assert.equal(ghRun(args, { env: made.env }), `${ISSUE_URL}\n`);
    assert.deepEqual(made.writes(), [['POST /issues', { title: 'T', body: 'B', labels: ['web'] }]]);
    const dropped = cloud({ ...LABELS, 'POST /issues': { ...issue, labels: [] } });
    assert.throws(() => ghRun(args, { env: dropped.env }), /issues\/71 without its labels: web/);
    assert.throws(() => ghRun(args.slice(0, -4), { env: made.env }), /without a title and a body/);
  });

  test('issue edit, comment and close', () => {
    const answers = {
      ...LABELS,
      '/issues/71': issue,
      'POST /issues/71/labels': [],
      'DELETE /issues/71/labels/web': [],
      'POST /issues/71/comments': { html_url: `${ISSUE_URL}#issuecomment-1` },
      'PATCH /issues/71': issue,
    };
    const { env, writes } = cloud(answers);
    ghRun(
      ['issue', 'edit', '71', ...REPO, '--remove-label', 'web', '--add-label', 'factory:task'],
      { env },
    );
    assert.equal(
      ghRun(['issue', 'comment', '71', ...REPO, '--body-file', '-'], { env, input: 'Hi' }),
      `${ISSUE_URL}#issuecomment-1\n`,
    );
    ghRun(['issue', 'close', '71', ...REPO, '--reason', 'not planned', '--comment', 'No.'], {
      env,
    });
    assert.deepEqual(writes(), [
      ['POST /issues/71/labels', { labels: ['factory:task'] }],
      ['DELETE /issues/71/labels/web'],
      ['POST /issues/71/comments', { body: 'Hi' }],
      ['POST /issues/71/comments', { body: 'No.' }],
      ['PATCH /issues/71', { state: 'closed', state_reason: 'not_planned' }],
    ]);
    const closed = cloud({ '/issues/71': { ...issue, state: 'closed' } });
    ghRun(['issue', 'close', '71', ...REPO, '--comment', 'x'], { env: closed.env });
    assert.deepEqual(closed.writes(), []);
    const halfway = cloud({ ...answers, 'PATCH /issues/71': REFUSED });
    assert.throws(
      () => ghRun(['issue', 'close', '71', ...REPO, '-c', 'x'], { env: halfway.env }),
      /`gh issue close` failed: gh: Validation Failed \(HTTP 422\)/,
    );
  });

  test('workflow run starts it with its inputs, and run watch is left to gh', () => {
    const { env, writes } = cloud({
      'POST /actions/workflows/staging-sentry.yml/dispatches': null,
    });
    ghRun(['workflow', 'run', 'staging-sentry.yml', ...REPO, '--ref', 'develop', '-f', 'sha=a=b'], {
      env,
    });
    assert.deepEqual(writes(), [
      [
        'POST /actions/workflows/staging-sentry.yml/dispatches',
        { ref: 'develop', inputs: { sha: 'a=b' } },
      ],
    ]);
    assert.equal(
      ghRun(['run', 'watch', '5', '--exit-status'], { env }),
      'real gh: run watch 5 --exit-status\n',
    );
  });
});

describe('the rest of scripts/ in a cloud session', () => {
  test('event listen answers as an older gh, so wait-pr.mjs polls', () => {
    const { env } = cloud({
      '/pulls/70': open,
      '/issues/70/comments': [],
      '/pulls/70/reviews': [],
    });
    const out = spawnSync(
      process.execPath,
      [...[join(BIN, 'wait-pr.mjs'), '70', ...REPO], ...['--interval', '1', '--timeout', '0.03']],
      // A folder without a git remote: --repo says it all.
      { encoding: 'utf8', env, cwd: dir },
    );
    assert.equal(out.status, 8, out.stderr);
    assert.equal(JSON.parse(out.stdout).event, 'timeout');
    assert.match(out.stderr, /polling instead/);
    assert.doesNotMatch(out.stderr, /Couldn't read|failed/);
  });

  test('being signed in is proved by a read, and names nobody', () => {
    const signedIn = cloud({ '/user': { login: 'octo' } });
    const args = ['auth', 'status', '--hostname', 'github.com'];
    assert.deepEqual(ghSucceeds(args, { env: signedIn.env }), { ok: true, detail: '' });
    assert.doesNotMatch(ghStatus(args, { env: signedIn.env }).stdout, /octo/);
    assert.equal(ghSucceeds(args, { env: cloud().env }).ok, false);
  });

  test('the setup checklist goes through REST too, and a refusal is a failed step', () => {
    const { env } = cloud();
    const gh = defaultExec(env);
    const out = gh(['gh', 'repo', 'view', ...REPO, '--json', 'name']);
    assert.deepEqual([out.status, JSON.parse(out.stdout)], [0, { name: 'todo-app' }]);
    assert.equal(gh(['gh', 'gist', 'list']).status, 1);
  });

  const files = readdirSync(BIN, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => ({
      name: relative('.', f).replaceAll('\\', '/'),
      text: readFileSync(join(BIN, f), 'utf8'),
    }));

  test('only lib/gh.mjs starts gh', () => {
    const starts = files
      .filter(
        ({ text }) =>
          /(?:spawn|exec)\w*\(\s*['"`]gh['"`]/.test(text) || /bin = env\.FACTORY_GH_BIN/.test(text),
      )
      .map(({ name }) => name);
    assert.deepEqual(starts, ['lib/gh.mjs']);
  });

  test('every GitHub command in scripts/ has a cloud form, with its flags and fields', () => {
    const NEEDS_COMPUTER = ['new-repo.mjs: repo create'];
    // Commands built elsewhere than in the call: what they are, checked by hand.
    /** @type {Record<string, string[][]>} */
    const BUILT = {
      'lib/staging-sentry.mjs: [kind': [
        ['variable', 'list', '--repo', 'o/n', '--json', 'name'],
        ['secret', 'list', '--repo', 'o/n', '--json', 'name'],
      ],
      'status.mjs: [kind': ['pr', 'issue'].map((kind) => [
        ...[kind, 'list', '--state', 'open', '--limit', '1'],
        ...['--json', 'number,title,url,labels'],
      ]),
      'lib/staging-url.mjs: args': [['variable', 'get', 'STAGING_URL', '--repo', 'o/n']],
      'protect-repo.mjs: args': [['api', 'repos/o/n/rulesets']],
      'protect-repo.mjs: [...args': [['api', '-X', 'PUT', 'repos/o/n/rulesets', '--input', '-']],
      'gh.mjs: args': allowedCommands(),
      // The callback that lib/rebuild.mjs calls with the lists checked there.
      'ledger.mjs: args': [],
      'lib/build-runs.mjs: args': [['api', 'repos/o/n/issues/3/comments']],
      // A setup step's own command. Those need the owner's computer.
      'lib/checklist.mjs: args': [],
    };
    /** @type {string[]} */
    const seen = [];
    /** @type {string[]} */
    const computer = [];
    let checked = 0;
    for (const { name, text } of files) {
      if (name === 'lib/gh.mjs' || name === 'lib/gh-rest.mjs') continue;
      assert.doesNotMatch(
        text,
        /= gh(?:Json|Run|Status|Succeeds)\b(?!\()/,
        `${name}: an alias hides calls`,
      );
      for (const { index, 0: call } of text.matchAll(/\bgh(?:Json|Run|Status|Succeeds)?\(\s*/g)) {
        const rest = text.slice(index + call.length);
        const args = literal(rest);
        const commands = args ? [args] : BUILT[key(name, rest)];
        // A comment or a parameter list, not a call.
        if (!commands && /^(?:\.\.\.|\)|\/\*\*|args\) =>)/.test(rest)) continue;
        assert.ok(commands, `${name}: can't tell which command this is: ${rest.slice(0, 60)}`);
        if (!args) seen.push(key(name, rest));
        for (const command of commands) {
          checked += 1;
          try {
            restGh(command, {
              run: () => {
                throw new Error('asked GitHub');
              },
              cwd: dir,
              env: {},
              input: 'text',
            });
          } catch (err) {
            const label = `${name}: ${command.slice(0, 2).join(' ')}`;
            if (NEEDS_COMPUTER.includes(label)) {
              assert.match(String(err), /needs your own computer/);
              computer.push(label);
            } else {
              assert.ok(!(err instanceof UnsupportedGhError), `${label}: ${err}`);
            }
          }
        }
      }
    }
    // One call each, so a new one can't hide behind the command listed for another.
    assert.deepEqual(seen.sort(), Object.keys(BUILT).sort());
    assert.deepEqual(computer.sort(), NEEDS_COMPUTER.sort());
    assert.ok(checked >= 50, `only ${checked} commands found`);
  });
});

/** Everything scripts/gh.mjs lets through: each command alone, then with each of its flags. */
function allowedCommands() {
  /** @type {Record<string, string>} */
  const VALUES = { json: 'number', jq: '.number', state: 'open', reason: 'completed' };
  return Object.entries(ALLOWED).flatMap(([name, { words, values = {}, switches = {} }]) => {
    const start = [...name.split(' '), ...(words ? ['5'] : [])];
    const json = /^(?:pr checks|label list)/.test(name) ? 'name' : 'number';
    const flags = [
      ...Object.values(values).map((flag) => {
        const value = flag === 'json' ? json : (VALUES[flag] ?? '1');
        return flag === 'jq' ? [`--json=${json}`, `--jq=.${json}`] : [`--${flag}=${value}`];
      }),
      ...Object.values(switches).map((flag) => [`--${flag}`]),
    ];
    const text = name.endsWith(' create') ? ['--title=T', '--body=B', '--head=h'] : [];
    const needed = name === 'label create' ? ['--color=D93F0B'] : text;
    // Without a change or a text, these are mistakes in gh too.
    const alone = / (?:edit|comment)$/.test(name) ? [] : [[]];
    return [...alone, ...flags].map((flag) => [
      ...start,
      ...needed.filter((n) => !(name === 'issue create' && n === '--head=h')),
      ...flag,
      '--repo=o/n',
    ]);
  });
}

/** How a call that isn't a plain list starts. @param {string} name @param {string} rest */
const key = (name, rest) => `${name}: ${/^\[?(?:\.{3})?\w+/.exec(rest)?.[0]}`;

/**
 * The command in an array literal such as `['pr', 'view', String(n), ...repo, '--json', 'state']`:
 * strings as they are, other values as "1", and `--repo o/n` for what's spread in. Null if the
 * first two aren't strings.
 * @param {string} source
 */
function literal(source) {
  if (!/^\[\s*'[a-z]+',\s*[^\s]/.test(source)) return null;
  /** @type {string[]} */
  const items = [''];
  let depth = 0;
  let quote = '';
  let inside = '';
  for (const [at, char] of [...source].entries()) {
    if (quote) {
      if (char === quote) quote = '';
    } else if ('\'`"'.includes(char)) quote = char;
    else if ('[({'.includes(char)) {
      depth += 1;
      if (depth === 1) continue;
    } else if ('])}'.includes(char)) {
      depth -= 1;
      if (depth === 0) {
        inside = source.slice(0, at);
        break;
      }
    } else if (char === ',' && depth === 1) {
      items.push('');
      continue;
    }
    items[items.length - 1] += char;
  }
  const words = items
    .map((i) => i.trim())
    .filter((i) => i && !i.startsWith('...'))
    .map((i) => /^'([^']*)'$/.exec(i)?.[1] ?? '1');
  // Labels and such that are spread in are flags too.
  const spread = [...inside.matchAll(/(?:=>|\?|:) \['(--[a-z-]+)'/g)];
  return [
    ...words,
    ...spread.flatMap(([, flag]) => [flag, 'x']),
    ...(words[0] === 'api' ? [] : ['--repo', 'o/n']),
  ];
}

// @ts-check
// Where an adoption is (R5, "Where an adoption is" in interfaces.md), as a new session sees it: a
// checkout with nothing of the factory's, and GitHub's answers.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { whereAdoption } from '../../plugins/factory/scripts/lib/adoption.mjs';
import { cloud, recorded, removeClouds } from '../fixtures/gh-rest/cloud.mjs';

const base = mkdtempSync(join(tmpdir(), 'factory-adoption-'));
after(() => {
  rmSync(base, { recursive: true, force: true });
  removeClouds();
});

const REPO = 'octo/todo-app';
const URL_7 = 'https://github.com/octo/todo-app/pull/7';
const SETTINGS = '/contents/.factory/product.json';
const DEVELOP = '/git/matching-refs/heads/develop';

/** @param {string} branch @param {object} [more] */
const pull = (branch, more = {}) => {
  const [one] = recorded['/pulls'];
  return {
    ...{ ...one, number: 7, html_url: URL_7, state: 'open', merged_at: null, labels: [] },
    ...{ head: { ...one.head, ref: branch }, base: { ...one.base, ref: 'main' }, ...more },
  };
};
const MERGED = { state: 'closed', merged_at: '2026-12-30T10:00:00Z' };
const ADOPTED = pull('factory/adopt', { ...MERGED, id: 6, number: 6 });
const CLOSED = { state: 'closed', merged_at: null };

/** The settings as GitHub gives them. @param {object} [more] */
const settings = (more = { existing: ['ipod.js'] }) => ({
  content: Buffer.from(
    JSON.stringify({
      ...{ name: 'todo-app', owner: 'octo', factoryRepo: 'octo/factory' },
      ...{ title: 'Player', description: 'Plays.', platforms: ['mobile'] },
      mobile: { id: 'com.acme.player', stores: ['ios'], expoProject: '', ascApp: '' },
      ...more,
    }),
  ).toString('base64'),
});

const fails = (/** @type {number} */ status) => ({ status, body: { message: 'No' } });

/** GitHub with nothing of the factory's but these. @param {Record<string, unknown>} answers */
const github = (answers = {}) =>
  cloud({
    ...{ '/pulls': [], '/issues': [], '/releases': [], [DEVELOP]: [] },
    [SETTINGS]: fails(404),
    ...answers,
  });
const develop = { [DEVELOP]: [{ ref: 'refs/heads/develop' }] };

/** Each state with its GitHub. @type {[string, Record<string, unknown>, string | null][]} */
const STATES = [
  ['none', {}, null],
  ['open', { '/pulls': [pull('factory/adopt')] }, URL_7],
  ['closed', { '/pulls': [pull('factory/adopt', CLOSED)] }, URL_7],
  ['merged', { '/pulls': [pull('factory/adopt', MERGED)], [SETTINGS]: settings() }, null],
  ['define', { ...develop, '/pulls': [ADOPTED], [SETTINGS]: settings() }, null],
];

/** Runs a script in a new clone. @param {string} name @param {string[]} args @param {{ env: NodeJS.ProcessEnv }} on */
function run(name, args, { env }, merged = false) {
  const dir = mkdtempSync(join(base, 'clone-'));
  if (merged) {
    mkdirSync(join(dir, '.factory'));
    const text = Buffer.from(settings().content, 'base64');
    writeFileSync(join(dir, '.factory', 'product.json'), text);
  }
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['remote', 'add', 'origin', `https://github.com/${REPO}.git`], { cwd: dir });
  const script = new URL(`../../plugins/factory/scripts/${name}.mjs`, import.meta.url);
  const r = spawnSync(process.execPath, [fileURLToPath(script), ...args], {
    ...{ cwd: dir, encoding: 'utf8', env: { ...env, FACTORY_DIR: '' } },
  });
  const ledger = join(dir, '.factory', 'ledger.json');
  return {
    ...{ code: r.status, out: r.stdout, err: r.stderr },
    ledger: existsSync(ledger) ? JSON.parse(readFileSync(ledger, 'utf8')) : null,
  };
}

describe('whereAdoption', () => {
  for (const [state, answers, url] of STATES)
    it(`"${state}", from GitHub alone`, () => {
      const got = whereAdoption(REPO, { cwd: base, env: github(answers).env });
      assert.equal(got.state, state);
      assert.equal(got.pr, url);
      assert.equal(got.next.url, url);
    });

  it('counts a repo with only a README, whose list of existing files is empty', () => {
    const { env } = github({ '/pulls': [ADOPTED], [SETTINGS]: settings({ existing: [] }) });
    assert.equal(whereAdoption(REPO, { cwd: base, env }).state, 'merged');
  });

  it('is past it once a spec PR is open or merged, and for a product that was never adopted', () => {
    const adopted = { ...develop, [SETTINGS]: settings() };
    for (const [answers, state] of /** @type {[Record<string, unknown>, string][]} */ ([
      [{ ...adopted, '/pulls': [pull('factory/spec')] }, 'past'],
      [{ ...adopted, '/pulls': [pull('factory/spec', MERGED)] }, 'past'],
      [{ ...adopted, '/pulls': [ADOPTED, pull('factory/spec', CLOSED)] }, 'define'],
      [{ ...adopted, '/pulls': [ADOPTED, pull('factory/specials', MERGED)] }, 'define'],
      // A copy of an adopted product.
      [{ ...adopted, '/pulls': [] }, 'past'],
      [{ ...develop, [SETTINGS]: settings({}) }, 'past'],
    ]))
      assert.equal(whereAdoption(REPO, { cwd: base, env: github(answers).env }).state, state);
  });

  it("takes no other branch, and no fork's PR, for its own", () => {
    const fork = { ...pull('factory/adopt'), head: { ref: 'factory/adopt', sha: 'a', repo: null } };
    const refs = {
      [DEVELOP]: [{ ref: 'refs/heads/develop-old' }],
      [SETTINGS]: settings(),
      '/pulls': [ADOPTED],
    };
    assert.equal(whereAdoption(REPO, { env: github({ '/pulls': [fork] }).env }).state, 'none');
    assert.equal(whereAdoption(REPO, { env: github(refs).env }).state, 'merged');
  });

  it('lets the owner start again when main has nothing of a PR that merged', () => {
    const { env } = github({ '/pulls': [pull('factory/adopt', MERGED)] });
    const got = whereAdoption(REPO, { env });
    assert.equal(got.state, 'closed');
    assert.match(got.next.text, /was merged, but main doesn't have/);
  });

  it('goes by the newest of its PRs', () => {
    const pulls = [pull('factory/adopt', { ...CLOSED, number: 3 }), pull('factory/adopt')];
    assert.equal(whereAdoption(REPO, { env: github({ '/pulls': pulls }).env }).state, 'open');
  });

  it("guesses nothing when GitHub doesn't answer, or won't show the repo", () => {
    for (const broken of [SETTINGS, '/pulls', DEVELOP, '']) {
      const bad = { [broken]: fails(broken ? 500 : 404) };
      const known = broken === DEVELOP ? { [SETTINGS]: settings(), '/pulls': [ADOPTED] } : {};
      const { env } = github({ ...known, ...bad });
      assert.throws(() => whereAdoption(REPO, { env }), /failed/, broken);
    }
  });
});

describe('without an origin', () => {
  it('status only says that there is no ledger', () => {
    const script = new URL('../../plugins/factory/scripts/status.mjs', import.meta.url);
    const cwd = mkdtempSync(join(base, 'plain-'));
    const env = { ...github().env, FACTORY_DIR: '' };
    const r = spawnSync(process.execPath, [fileURLToPath(script)], { cwd, env, encoding: 'utf8' });
    assert.match(r.stdout, /^No factory ledger here[^\n]*new product\.\n$/);
  });
});

describe('ledger rebuild on a repo being adopted', () => {
  it('starts at define once its PR has merged, without --new', () => {
    for (const [state, answers] of STATES.slice(3)) {
      const old = run('ledger', ['rebuild'], github(answers));
      assert.equal(old.code, 1);
      assert.equal(old.ledger, null);
      assert.match(old.err, /git pull\), then start a new session/);
      const got = run('ledger', ['rebuild'], github(answers), true);
      assert.equal(got.code, 0, `${state}: ${got.err}`);
      assert.equal(got.ledger.stage, 'define');
      assert.deepEqual(got.ledger.platforms, ['mobile']);
    }
  });

  it('starts nothing before that, and gives the link', () => {
    for (const [state, answers, url] of STATES.slice(0, 3)) {
      const got = run('ledger', ['rebuild', '--platforms', 'web'], github(answers));
      assert.equal(got.code, 1, state);
      assert.equal(got.ledger, null);
      assert.ok(got.err.includes(url ?? "doesn't look like a factory product"), got.err);
    }
  });

  it('never goes back to define once a spec PR has merged, with or without its label', () => {
    const adopted = { ...develop, [SETTINGS]: settings() };
    const labels = [{ name: 'factory:spec' }];
    const spec = pull('factory/spec', { ...MERGED, labels, merge_commit_sha: 'abc' });
    const answers = { ...adopted, '/pulls': [spec], '/pulls/7': spec, '/pulls/7/files': [] };
    const comments = { '/issues/7/comments': [], '/contents/spec/cycles': fails(404) };
    const labelled = run(
      'ledger',
      ['rebuild', '--platforms', 'mobile'],
      github({ ...answers, ...comments }),
    );
    assert.equal(labelled.code, 0, labelled.err);
    assert.notEqual(labelled.ledger.stage, 'define');
    const bare = run(
      'ledger',
      ['rebuild'],
      github({ ...adopted, '/pulls': [{ ...spec, labels: [] }] }),
    );
    assert.equal(bare.code, 1);
    assert.equal(bare.ledger, null);
  });

  it("writes nothing when GitHub can't be read", () => {
    const got = run('ledger', ['rebuild'], github({ [SETTINGS]: fails(500) }));
    assert.equal(got.code, 4);
    assert.equal(got.ledger, null);
  });
});

describe('status on a repo being adopted', () => {
  it('says the state and the next step, as text and as JSON', () => {
    for (const [state, answers, url] of STATES.slice(1)) {
      const text = run('status', [], github(answers));
      const json = JSON.parse(run('status', ['--json'], github(answers)).out);
      assert.equal(text.code, 0);
      assert.equal(json.adoption, state);
      assert.equal(json.pr, url);
      assert.ok(text.out.includes(json.next.text), text.out);
      if (url) assert.ok(text.out.includes(url));
      assert.match(text.out, state === 'open' ? /Next \(You\)/ : /Command: \/factory:start/);
    }
  });

  it('says what it did before for any other repo, and that GitHub could not be checked', () => {
    const none = run('status', [], github());
    assert.equal(none.code, 1);
    assert.match(none.out, /^No factory ledger here[^\n]*new product\.\n$/);
    const offline = run('status', [], github({ [SETTINGS]: fails(500) }));
    assert.equal(offline.code, 1);
    assert.match(offline.out, /couldn't be checked/);
  });
});

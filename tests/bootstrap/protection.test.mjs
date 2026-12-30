// @ts-check
// T26: protect-repo against a simulated GitHub (create, already correct, wrong settings fixed).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { probe } from '../../plugins/factory/scripts/build-plan.mjs';
import {
  RULESETS,
  protect,
  rulesetProblems,
  verify,
} from '../../plugins/factory/scripts/lib/protection.mjs';
import { cloud, recorded, removeClouds } from '../fixtures/gh-rest/cloud.mjs';

after(removeClouds);

const REPO = 'o/r';
const FILES = new URL(
  '../../plugins/factory/templates/common/.factory/protection/',
  import.meta.url,
);
const CLI = fileURLToPath(
  new URL('../../plugins/factory/scripts/protect-repo.mjs', import.meta.url),
);

/**
 * A small in-memory GitHub with the endpoints protect-repo uses. Like GitHub, it adds fields
 * of its own to what it stores, so comparisons must ignore extras.
 */
function fakeGitHub() {
  const state = {
    /** @type {any[]} */
    rulesets: [],
    /** @type {any} */
    env: null,
    /** @type {any[]} */
    policies: [],
    scanning: false,
    nextId: 100,
  };
  /** @type {string[]} */
  const calls = [];
  const clone = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));
  /** @type {import('../../plugins/factory/scripts/lib/protection.mjs').Api} */
  const api = (method, endpoint, body) => {
    calls.push(`${method} ${endpoint.split('?')[0]}`);
    const path = endpoint.split('?')[0].replace(`repos/${REPO}`, '');
    const b = /** @type {any} */ (body);
    if (method === 'GET' && endpoint === 'user') return { id: 42, login: 'owner' };
    if (path === '' && method === 'GET') {
      const status = state.scanning ? 'enabled' : 'disabled';
      return {
        full_name: REPO,
        private: false,
        security_and_analysis: {
          secret_scanning: { status },
          secret_scanning_push_protection: { status },
        },
      };
    }
    if (path === '' && method === 'PATCH') {
      state.scanning = b.security_and_analysis.secret_scanning_push_protection.status === 'enabled';
      return {};
    }
    if (path === '/rulesets' && method === 'GET') {
      return state.rulesets.map((r) => ({ id: r.id, name: r.name, enforcement: r.enforcement }));
    }
    if (path === '/rulesets' && method === 'POST') {
      const stored = { ...clone(b), id: state.nextId++, source_type: 'Repository', source: REPO };
      for (const rule of stored.rules) {
        if (rule.type === 'pull_request')
          rule.parameters.allowed_merge_methods = ['merge', 'squash', 'rebase'];
      }
      state.rulesets.push(stored);
      return stored;
    }
    const rs = /^\/rulesets\/(\d+)$/.exec(path);
    if (rs) {
      const k = state.rulesets.findIndex((r) => r.id === Number(rs[1]));
      if (method === 'GET') return k < 0 ? null : clone(state.rulesets[k]);
      if (method === 'PUT') state.rulesets[k] = { ...clone(b), id: Number(rs[1]) };
      return state.rulesets[k];
    }
    if (path === '/environments/production') {
      if (method === 'GET') return state.env && clone(state.env);
      if (method === 'PUT') {
        const rules = [];
        if (b.reviewers?.length) {
          rules.push({
            type: 'required_reviewers',
            reviewers: b.reviewers.map((/** @type {any} */ r) => ({
              type: r.type,
              reviewer: { id: r.id },
            })),
          });
        }
        state.env = {
          name: 'production',
          protection_rules: rules,
          deployment_branch_policy: b.deployment_branch_policy,
        };
        return state.env;
      }
    }
    if (path === '/environments/production/deployment-branch-policies') {
      if (!state.env) return null;
      if (method === 'GET')
        return { total_count: state.policies.length, branch_policies: clone(state.policies) };
      if (method === 'POST') {
        const p = { id: state.nextId++, name: b.name, type: b.type };
        state.policies.push(p);
        return p;
      }
    }
    const pol = /^\/environments\/production\/deployment-branch-policies\/(\d+)$/.exec(path);
    if (pol && method === 'DELETE') {
      state.policies = state.policies.filter((p) => p.id !== Number(pol[1]));
      return null;
    }
    throw new Error(`fake GitHub has no ${method} ${endpoint}`);
  };
  return { api, state, calls };
}

const writes = (/** @type {string[]} */ calls) => calls.filter((c) => !c.startsWith('GET '));

describe('protect', () => {
  it('protects a new repo, and everything verifies', () => {
    const gh = fakeGitHub();
    const done = protect(gh.api, REPO);
    assert.deepEqual(done, [
      'created ruleset factory-main',
      'created ruleset factory-develop',
      'created environment production',
      'production: deploys allowed from main',
      'turned on secret scanning and push protection',
    ]);
    assert.ok(verify(gh.api, REPO).every((c) => c.ok));
    const main = gh.state.rulesets.find((r) => r.name === 'factory-main');
    assert.deepEqual(main.bypass_actors, []);
    assert.deepEqual(
      main.rules.map((/** @type {any} */ r) => r.type),
      ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks'],
    );
    assert.equal(gh.state.env.protection_rules.length, 0, 'no deploy approval by default');
  });

  it('changes nothing on a second run except re-saving the environment', () => {
    const gh = fakeGitHub();
    protect(gh.api, REPO);
    gh.calls.length = 0;
    const done = protect(gh.api, REPO);
    assert.deepEqual(writes(gh.calls), ['PUT repos/o/r/environments/production']);
    assert.ok(done.includes('ruleset factory-main already correct'));
  });

  it('fixes settings that are wrong', () => {
    const gh = fakeGitHub();
    protect(gh.api, REPO);
    const main = gh.state.rulesets.find((r) => r.name === 'factory-main');
    main.enforcement = 'evaluate';
    main.bypass_actors = [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }];
    main.rules = main.rules.filter((/** @type {any} */ r) => r.type !== 'required_status_checks');
    gh.state.policies.push({ id: 999, name: 'develop', type: 'branch' });
    gh.state.scanning = false;

    const before = verify(gh.api, REPO);
    assert.deepEqual(
      before.filter((c) => !c.ok).map((c) => `${c.id}: ${c.note}`),
      [
        'ruleset factory-main: enforcement is evaluate, has a bypass list, no required_status_checks rule',
        'environment production (main only): deploys allowed from: branch:main, branch:develop',
        'secret scanning and push protection: off',
      ],
    );
    const done = protect(gh.api, REPO);
    assert.ok(done.some((d) => d.startsWith('fixed ruleset factory-main')));
    assert.ok(done.includes('production: removed deploys from branch develop'));
    assert.ok(verify(gh.api, REPO).every((c) => c.ok));
  });

  it('adds the owner as a deploy reviewer on request, and keeps reviewers on later runs', () => {
    const gh = fakeGitHub();
    protect(gh.api, REPO, { requireApproval: true });
    const reviewers = () =>
      gh.state.env.protection_rules[0]?.reviewers.map((/** @type {any} */ r) => r.reviewer.id);
    assert.deepEqual(reviewers(), [42]);
    protect(gh.api, REPO);
    assert.deepEqual(reviewers(), [42], 'a run without the flag never removes approval');
  });
});

describe('verify', () => {
  it('only reads', () => {
    const gh = fakeGitHub();
    const checks = verify(gh.api, REPO);
    assert.deepEqual(writes(gh.calls), []);
    assert.ok(checks.every((c) => !c.ok));
    assert.equal(checks.find((c) => c.id.startsWith('environment'))?.note, 'missing');
  });
});

describe('rulesetProblems', () => {
  it('catches a ruleset that protects nothing, or that cannot be read whole', () => {
    for (const want of RULESETS) {
      assert.deepEqual(rulesetProblems(want, want), []);
      const noList = { ...want, bypass_actors: undefined };
      const { include } = want.conditions.ref_name;
      for (const [have, problem] of /** @type {[any, RegExp][]} */ ([
        [{ ...want, target: 'tag' }, /applies to tag/],
        [{ ...want, target: undefined }, /not branches/],
        [{ ...want, conditions: { ref_name: { include, exclude: include } } }, /leaves some/],
        [{ ...want, conditions: { ref_name: { include } } }, /leaves some/],
        [{ ...noList, current_user_can_bypass: 'always' }, /can't be read/],
        [{ ...want, bypass_actors: [{ actor_id: 5 }] }, /has a bypass list/],
      ])) {
        const problems = rulesetProblems(have, want);
        assert.equal(problems.length, 1, problems.join());
        assert.match(problems[0], problem);
      }
    }
  });

  it('ignores fields GitHub adds, and catches a changed parameter', () => {
    const want = RULESETS[0];
    const have = JSON.parse(JSON.stringify(want));
    have.id = 1;
    have.rules[2].parameters.allowed_merge_methods = ['squash'];
    assert.deepEqual(rulesetProblems(have, want), []);
    have.rules[2].parameters.required_approving_review_count = 1;
    have.conditions.ref_name.include = ['~DEFAULT_BRANCH'];
    assert.deepEqual(rulesetProblems(have, want), [
      'targets the wrong branch',
      'pull_request rule differs',
    ]);
  });
});

describe('protect-repo CLI', () => {
  /** protect-repo --check, and what Build makes of it, in a cloud session. */
  const PROXY = 'GitHub access is not permitted through this proxy.';
  const ENV = '/environments/production';
  const enabled = { status: 'enabled' };
  const SCANNING = { secret_scanning: enabled, secret_scanning_push_protection: enabled };
  const rulesets = RULESETS.map((r, i) => ({ ...r, id: i + 1 }));
  const good = {
    '': { ...recorded[''], private: false, security_and_analysis: SCANNING },
    '/rulesets': rulesets.map(({ id, name }) => ({ id, name })),
    '/rulesets/1': rulesets[0],
    '/rulesets/2': rulesets[1],
    [ENV]: { deployment_branch_policy: { custom_branch_policies: true } },
    [`${ENV}/deployment-branch-policies`]: { branch_policies: [{ name: 'main', type: 'branch' }] },
  };
  const refused = (/** @type {string} */ message, status = 403) => ({ status, body: { message } });
  /** @param {Record<string, unknown>} change */
  const check = (change) => {
    const { env, writes } = cloud({ ...good, ...change });
    const args = ['octo/todo-app', '--check'];
    const out = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env });
    // The script names its method, GET included.
    assert.deepEqual(
      writes().filter(([call]) => !call.startsWith('GET ')),
      [],
    );
    const before = { ...process.env };
    Object.assign(process.env, env);
    try {
      return {
        status: out.status,
        stdout: out.stdout,
        seen: probe(['protect-repo.mjs', ...args], 'x'),
      };
    } finally {
      for (const name of Object.keys(env)) if (!(name in before)) delete process.env[name];
      Object.assign(process.env, before);
    }
  };

  it('warns about only what a cloud session cannot read', () => {
    const all = check({});
    assert.equal(all.status, 0, all.stdout);
    assert.deepEqual(all.seen, { ok: true, detail: 'protect-repo passed' });
    for (const path of [ENV, `${ENV}/deployment-branch-policies`]) {
      const out = check({ [path]: refused(PROXY) });
      assert.equal(out.status, 0, out.stdout);
      assert.match(out.stdout, /⚠️ +environment production/);
      assert.match(out.stdout, /is protected, as far as a cloud session can tell/);
      assert.deepEqual(out.seen.warnings, [
        "environment production (main only) — couldn't be read from a cloud session",
      ]);
    }
  });

  it('passes when the owner has imported the two files that a product has', () => {
    const files = RULESETS.map((want) => {
      const text = readFileSync(new URL(`${want.name}.json`, FILES), 'utf8');
      assert.deepEqual(JSON.parse(text), want, want.name);
      return JSON.parse(text);
    });
    assert.deepEqual(readdirSync(FILES).sort(), RULESETS.map((r) => `${r.name}.json`).sort());
    // As GitHub keeps them: with an id, and with fields of its own.
    const [main, develop] = files.map((r, i) => ({ ...r, id: i + 1, source_type: 'Repository' }));
    const imported = {
      '/rulesets': [main, develop].map(({ id, name }) => ({ id, name })),
      ...{ '/rulesets/1': main, '/rulesets/2': develop },
    };
    assert.equal(check(imported).status, 0);
    // With only one of them, Build still refuses.
    for (const kept of [main, develop]) {
      const { status, seen } = check({
        ...imported,
        '/rulesets': [{ id: kept.id, name: kept.name }],
      });
      assert.deepEqual([status, seen.ok], [1, false], kept.name);
    }
  });

  it('fails when any branch may deploy, and keeps the warning when a ruleset is wrong', () => {
    const open = check({
      [ENV]: { deployment_branch_policy: null },
      [`${ENV}/deployment-branch-policies`]: refused(PROXY),
    });
    assert.equal(open.status, 1, open.stdout);
    const both = check({ '/rulesets': [], [ENV]: refused(PROXY) });
    assert.equal(both.seen.ok, false);
    assert.equal(both.seen.warnings?.length, 1);
  });

  it('still fails for a ruleset that is missing, wrong or unreadable, and for other errors', () => {
    const env = { [ENV]: refused(PROXY) };
    for (const [change, status] of /** @type {[Record<string, unknown>, number][]} */ ([
      [{ '/rulesets': good['/rulesets'].slice(0, 1) }, 1],
      [{ '/rulesets': good['/rulesets'].slice(1) }, 1],
      [{ '/rulesets/1': { ...rulesets[0], enforcement: 'disabled' } }, 1],
      [{ '/rulesets/2': { ...rulesets[1], rules: [] } }, 1],
      [{ '/rulesets': refused(PROXY) }, 4],
      [{ '/rulesets/1': refused(PROXY) }, 4],
      [{ '/rulesets/2': refused(PROXY) }, 4],
      [{ [ENV]: refused('Must have admin rights to Repository.') }, 4],
      [{ [ENV]: refused('Server Error', 502) }, 4],
      [{ [ENV]: refused('Not Found', 404) }, 1],
    ])) {
      const out = check({ ...env, ...change });
      assert.equal(out.status, status, `${JSON.stringify(change).slice(0, 200)}\n${out.stdout}`);
      assert.equal(out.seen.ok, false);
      assert.equal(Boolean(out.seen.unread), status === 4);
    }
  });

  it('rejects bad arguments', () => {
    for (const args of [[], ['not-a-repo'], ['o/r', 'extra'], ['o/r', '--nope']]) {
      const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
      assert.equal(r.status, 2, args.join(' '));
      assert.match(r.stderr, /usage/);
    }
  });
});

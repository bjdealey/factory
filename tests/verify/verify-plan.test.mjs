// @ts-check
// T45: what /factory:verify does next, from the ledger and GitHub (verify-plan.mjs's assess).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide, findingIssue } from '../../plugins/factory/bin/lib/fix-loop.mjs';
import { assess, deployBlockers, latestRelease } from '../../plugins/factory/bin/verify-plan.mjs';
import { finding, STAGING } from './harness.mjs';

const SHA = 'abc1234def5678abc1234def5678abc1234def5';
const PLUGIN = '/plugins/factory';

/** @param {number} number @param {string[]} labels */
const task = (number, ...labels) => ({
  number,
  title: `Task ${number}`,
  labels: ['factory:task', ...labels].map((name) => ({ name })),
});

/**
 * Facts for a product ready to verify, with overrides.
 * @param {Record<string, any>} [extra]
 * @returns {any}
 */
const facts = (extra = {}) => ({
  repo: 'o/r',
  platforms: ['web'],
  stage: 'verify',
  gate1: { state: 'passed', pr: 3, at: '2026-12-15T10:00:00Z' },
  gate2: null,
  guard: { ok: true, detail: 'in o/r, with the guard registered' },
  releasePr: null,
  developSha: SHA,
  ahead: 12,
  mainAhead: 0,
  openTasks: [task(4, 'factory:planned')],
  found: [],
  previousTag: '',
  previousAt: null,
  changedSinceTag: ['apps/web/src/App.tsx', 'apps/api/migrations/0001_init.sql', 'README.md'],
  devtools: false,
  skills: { ok: true, detail: 'doctor passed' },
  ci: {
    databaseId: 9,
    headSha: SHA,
    status: 'completed',
    conclusion: 'success',
    url: 'https://github.com/o/r/actions/runs/9',
  },
  preview: { url: STAGING, ready: true, detail: 'staging runs abc1234' },
  ...extra,
});

/** @param {Record<string, any>} [extra] */
const plan = (extra) => assess(facts(extra), { plugin: PLUGIN });

describe('verify-plan assess', () => {
  it('ready: every check passes and the workflow gets its args', () => {
    const result = plan();
    assert.equal(result.next, 'verify');
    assert.equal(result.ok, true);
    assert.ok(result.checks.every((c) => c.ok));
    assert.deepEqual(result.args, {
      repo: 'o/r',
      plugin: PLUGIN,
      stagingUrl: STAGING,
      sha: SHA,
      previousTag: '',
      migrations: ['apps/api/migrations/0001_init.sql'],
      devtools: false,
      loop: 0,
      ciUrl: 'https://github.com/o/r/actions/runs/9',
    });
  });

  it('counts fix loops already run from the found-in-verify issues since gate 1', () => {
    const issue = (/** @type {number} */ loop, /** @type {string} */ createdAt) => ({
      body: findingIssue(finding(), loop, 0).body,
      createdAt,
    });
    const result = plan({
      found: [issue(1, '2026-12-16T09:00:00Z'), issue(2, '2026-11-01T09:00:00Z')],
    });
    assert.equal(result.args?.loop, 1);
  });

  it('gives each release its own fix loops, counted from the later of gate 1 and the last release', () => {
    const issue = (/** @type {number} */ loop, /** @type {string} */ createdAt) => ({
      body: findingIssue(finding(), loop, 0).body,
      createdAt,
    });
    const first = [issue(1, '2026-12-16T09:00:00Z'), issue(2, '2026-12-16T12:00:00Z')];
    const released = { previousTag: 'v0.1.0', previousAt: '2026-12-17T10:00:00Z' };
    const next = (/** @type {Record<string, any>} */ extra) => {
      const loop = plan(extra).args?.loop ?? -1;
      const result = { missing: [], blocking: [finding()], loop, release: null };
      return { from: loop, ...decide({ status: 'fail', ...result }, loop) };
    };
    // The pilot's fault: the first release used both loops, so the second got none.
    const second = next({ ...released, found: first });
    assert.deepEqual([second.from, second.next, second.loop], [0, 'fix', 1]);
    assert.equal(next({ found: first }).next, 'blocked', 'the first release still has two');
    const used = [...first, issue(1, '2026-12-18T09:00:00Z'), issue(2, '2026-12-18T12:00:00Z')];
    assert.equal(next({ ...released, found: used }).next, 'blocked');
    // A hotfix released between two loops is the previous release from then on.
    const hotfix = { previousTag: 'v0.1.1', previousAt: '2026-12-18T10:30:00Z' };
    const between = [...first, issue(1, '2026-12-18T09:00:00Z')];
    assert.equal(plan({ ...hotfix, found: between }).args?.loop, 0);
    assert.equal(plan({ ...hotfix, found: used }).args?.loop, 2);
    // A second build-out: gate 1 is later than the release.
    const again = { state: 'passed', pr: 9, at: '2026-12-19T10:00:00Z' };
    assert.equal(plan({ ...released, gate1: again, found: used }).args?.loop, 0);
  });

  it('takes the newest published version as the previous release, and needs its date', () => {
    const release = (
      /** @type {string} */ tagName,
      /** @type {string | null} */ publishedAt,
      isDraft = false,
    ) => ({ tagName, publishedAt, isDraft });
    assert.equal(latestRelease([]), null);
    assert.deepEqual(
      latestRelease([
        release('v0.1.0', '2026-12-01T10:00:00Z'),
        release('v0.1.1', '2026-12-03T10:00:00Z'),
        release('v0.2.0', null, true),
        release('nightly', null),
        release('v0.2.0-rc1', '2026-12-04T10:00:00Z'),
        release('v0.2.0;id', '2026-12-04T10:00:00Z'),
      ]),
      { tag: 'v0.1.1', at: '2026-12-03T10:00:00Z' },
    );
    for (const at of [null, '', 'soon']) {
      assert.throws(
        () => latestRelease([release('v0.1.0', '2026-12-01T10:00:00Z'), release('v0.2.0', at)]),
        /no publish date for release v0\.2\.0/,
      );
    }
  });

  it('issues still to build go to Build first; blocked ones block', () => {
    const build = plan({ openTasks: [task(5, 'factory:ready'), task(6, 'factory:in-progress')] });
    assert.equal(build.next, 'build');
    assert.deepEqual(
      build.buildIssues.map((i) => i.number),
      [5, 6],
    );
    const blocked = plan({ openTasks: [task(5, 'factory:ready'), task(7, 'factory:blocked')] });
    assert.equal(blocked.next, 'blocked');
    assert.equal(blocked.ok, false);
    assert.match(blocked.detail, /blocked: #7/);
  });

  it('nothing to release when develop has nothing main lacks', () => {
    assert.equal(plan({ ahead: 0 }).next, 'nothing');
  });

  it('blocks without the guard, gate 1 or the skills', () => {
    const guard = plan({ guard: { ok: false, detail: 'this checkout is x/y, not o/r' } });
    assert.equal(guard.next, 'blocked');
    assert.match(guard.checks[0].fix, /new Claude Code session in the product folder/);
    assert.match(
      plan({ gate1: { state: 'pending', pr: 3, at: null } }).detail,
      /gate 1 is pending/,
    );
    assert.match(
      plan({ skills: { ok: false, detail: 'doctor reported' } }).detail,
      /factory:doctor/,
    );
    assert.match(plan({ mainAhead: 2 }).detail, /main has 2 commit\(s\) develop lacks/);
    assert.match(
      plan({
        mainAhead: 2,
        syncDevelop: { databaseId: 8, status: 'queued', conclusion: '', url: 'u' },
      }).checks.find((c) => c.id === 'develop-has-main')?.fix ?? '',
      /^Wait for sync-develop, .*: gh run watch 8 --repo /,
    );
  });

  it('reads ci and staging only when everything cheaper passed', () => {
    const early = plan({ ci: undefined, preview: undefined });
    assert.equal(early.next, 'read-deploy');
    assert.equal(plan({ ci: undefined, preview: undefined, ahead: 0 }).next, 'nothing');
  });

  it('blocks on red or unfinished ci, and on staging not running develop HEAD', () => {
    const red = plan({ ci: { ...facts().ci, conclusion: 'failure' } });
    assert.equal(red.next, 'blocked');
    assert.match(red.detail, /failure.*Fix develop until ci is green/);
    const running = plan({ ci: { ...facts().ci, status: 'in_progress', conclusion: '' } });
    assert.match(running.detail, /still in_progress.*once ci on develop finishes/);
    assert.match(plan({ ci: null }).detail, /ci never ran on develop abc1234/);
    const staging = plan({
      preview: { url: STAGING, ready: false, detail: 'staging runs 9999999' },
    });
    assert.equal(staging.next, 'blocked');
    assert.match(staging.detail, /staging runs 9999999.*Railway/);
    assert.equal(plan({ platforms: ['api'], preview: null }).next, 'verify');
  });

  it('says a failed check on develop HEAD is why staging never deployed it (T36)', () => {
    const run = (/** @type {Record<string, any>} */ extra) => ({
      databaseId: 1,
      workflowName: 'ci',
      status: 'completed',
      conclusion: 'success',
      attempt: 1,
      url: 'https://github.com/o/r/actions/runs/1',
      ...extra,
    });
    const behind = { url: STAGING, ready: false, detail: 'gave up after 0 s: reports 607d6af' };
    const failed = plan({
      preview: behind,
      developRuns: [
        run({}),
        run({
          databaseId: 2,
          workflowName: 'sentry-staging',
          conclusion: 'failure',
          url: 'https://github.com/o/r/actions/runs/2',
        }),
      ],
    });
    assert.equal(failed.next, 'blocked');
    const check = failed.checks.find((c) => c.id === 'staging');
    assert.match(
      check?.detail ?? '',
      /^staging can't run abc1234: Railway deploys develop only once every check on it passes, and sentry-staging \(https:\/\/github\.com\/o\/r\/actions\/runs\/2\) has failed$/,
    );
    assert.match(check?.fix ?? '', /gh secret set <NAME> --env staging --repo o\/r/);
    assert.match(check?.fix ?? '', /Re-running the check doesn't make Railway deploy/);

    const rerun = plan({
      preview: behind,
      developRuns: [run({}), run({ databaseId: 2, workflowName: 'sentry-staging', attempt: 2 })],
    });
    const again = rerun.checks.find((c) => c.id === 'staging');
    assert.match(again?.detail ?? '', /sentry-staging failed on it before passing on a re-run/);
    assert.match(again?.fix ?? '', /^In Railway, redeploy develop's latest commit/);

    // Staging running HEAD is all that matters; with no failed check the old advice stands.
    assert.equal(plan({ developRuns: [run({ conclusion: 'failure' })] }).next, 'verify');
    const plain = plan({ preview: behind, developRuns: [run({})] });
    assert.match(plain.detail, /reports 607d6af.*look at the staging deploy logs in Railway/);
  });

  it('counts only the newest run of each workflow on develop HEAD', () => {
    const runs = [
      {
        databaseId: 5,
        workflowName: 'ci',
        status: 'completed',
        conclusion: 'cancelled',
        attempt: 1,
        url: 'u5',
      },
      {
        databaseId: 6,
        workflowName: 'ci',
        status: 'completed',
        conclusion: 'success',
        attempt: 1,
        url: 'u6',
      },
      {
        databaseId: 7,
        workflowName: 'e2e',
        status: 'in_progress',
        conclusion: '',
        attempt: 1,
        url: 'u7',
      },
      {
        databaseId: 8,
        workflowName: 'lint',
        status: 'completed',
        conclusion: 'timed_out',
        attempt: 1,
        url: 'u8',
      },
    ];
    const { failed, rerun } = deployBlockers(runs);
    assert.deepEqual(
      failed.map((r) => r.url),
      ['u8'],
    );
    assert.deepEqual(rerun, []);
  });

  it('an open release PR that describes develop HEAD waits at Gate 2; a stale one re-verifies', () => {
    const body = (/** @type {string} */ sha) =>
      `**Merging this PR is Gate 2.** ...\n## Evidence\n- Staging: ${STAGING} (sha ${sha})\n`;
    const current = plan({ releasePr: { number: 41, url: '', body: body(SHA.slice(0, 7)) } });
    assert.equal(current.next, 'gate2');
    assert.equal(current.releasePr, 41);
    const stale = plan({ releasePr: { number: 41, url: '', body: body('9999999') } });
    assert.equal(stale.next, 'verify');
    assert.equal(stale.releasePr, 41);
  });

  it('a merged release PR whose release is not recorded goes to the release watch', () => {
    const watch = plan({ stage: 'released', gate2: { pr: 41, merged: true }, ahead: 0 });
    assert.equal(watch.next, 'watch');
    assert.equal(watch.releasePr, 41);
    assert.equal(plan({ stage: 'gate2', gate2: { pr: 41, merged: true } }).next, 'watch');
    assert.equal(
      plan({ stage: 'operate', gate2: { pr: 41, merged: true }, ahead: 0 }).next,
      'nothing',
    );
    assert.equal(plan({ stage: 'gate2', gate2: { pr: 41, merged: false } }).next, 'verify');
  });

  it('checks the guard before anything else, even a merged release PR', () => {
    const unguarded = plan({
      guard: { ok: false, detail: "this folder isn't a git checkout" },
      stage: 'released',
      gate2: { pr: 41, merged: true },
    });
    assert.equal(unguarded.next, 'blocked');
    assert.deepEqual(
      unguarded.checks.map((c) => c.id),
      ['guard'],
    );
  });

  it('uses the devtools sweep only when the repo configures it', () => {
    assert.equal(plan({ devtools: true }).args?.devtools, true);
  });
});

describe('verify-plan.mjs', () => {
  it('outside the product checkout: blocked on the guard, without reading GitHub', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-verify-plan-'));
    try {
      const bin = fileURLToPath(new URL('../../plugins/factory/bin/', import.meta.url));
      const env = {
        ...process.env,
        FACTORY_DIR: join(dir, 'factory'),
        FACTORY_GH_BIN: fileURLToPath(new URL('../build/gh-stub.mjs', import.meta.url)),
        GH_STUB_DIR: dir,
        GIT_CEILING_DIRECTORIES: tmpdir(),
      };
      mkdirSync(join(dir, 'factory'));
      const init = spawnSync(
        process.execPath,
        [
          join(bin, 'ledger.mjs'),
          'init',
          '--product',
          'demo',
          '--repo',
          'o/r',
          '--platforms',
          'web',
        ],
        { encoding: 'utf8', cwd: dir, env },
      );
      assert.equal(init.status, 0, init.stderr);
      const out = spawnSync(process.execPath, [join(bin, 'verify-plan.mjs')], {
        encoding: 'utf8',
        cwd: dir,
        env,
      });
      assert.equal(out.status, 1, out.stderr);
      const json = JSON.parse(out.stdout);
      assert.equal(json.next, 'blocked');
      assert.equal(json.checks[0].id, 'guard');
      assert.match(json.detail, /isn't a git checkout.*new Claude Code session/);
      assert.ok(!existsSync(join(dir, 'calls.log')), 'gh was never called');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 4 without args when the previous release cannot be read or dated', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-verify-plan-'));
    try {
      const bin = fileURLToPath(new URL('../../plugins/factory/bin/', import.meta.url));
      const product = join(dir, 'product');
      const env = {
        ...process.env,
        FACTORY_DIR: join(product, '.factory'),
        FACTORY_GH_BIN: fileURLToPath(new URL('../build/gh-stub.mjs', import.meta.url)),
        GH_STUB_DIR: dir,
      };
      const run = (/** @type {string} */ command, /** @type {string[]} */ args) => {
        const out = spawnSync(command, args, { encoding: 'utf8', cwd: product, env });
        return { ...out, text: `${out.stdout}${out.stderr}` };
      };
      const git = (/** @type {string[]} */ ...args) => {
        const out = run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
        assert.equal(out.status, 0, out.text);
      };
      // The guard check reads the repo's name from the end of origin's address.
      const origin = join(dir, 'github.com', 'o', 'r.git').replaceAll('\\', '/');
      mkdirSync(join(product, '.factory', 'hooks'), { recursive: true });
      mkdirSync(join(product, '.claude'));
      writeFileSync(join(product, '.factory', 'hooks', 'guard.mjs'), '');
      writeFileSync(join(product, '.claude', 'settings.json'), '".factory/hooks/guard.mjs"');
      git('init', '-q', '--bare', origin);
      git('init', '-q', '-b', 'main');
      git('remote', 'add', 'origin', origin);
      git('commit', '-q', '--allow-empty', '-m', 'start');
      git('push', '-q', 'origin', 'main', 'main:develop');
      const args = ['--product', 'demo', '--repo', 'o/r', '--platforms', 'web'];
      const init = run(process.execPath, [join(bin, 'ledger.mjs'), 'init', ...args]);
      assert.equal(init.status, 0, init.text);
      for (const releases of [
        [{ tagName: 'v0.1.0', isDraft: false, publishedAt: null }],
        'not a list',
      ]) {
        writeFileSync(join(dir, 'state.json'), JSON.stringify({ issues: [], prs: [], releases }));
        const out = run(process.execPath, [join(bin, 'verify-plan.mjs')]);
        assert.equal(out.status, 4, out.text);
        const json = JSON.parse(out.stdout);
        assert.equal(json.next, 'blocked');
        assert.equal(json.args, undefined);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

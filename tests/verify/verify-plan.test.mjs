// @ts-check
// T45: what /factory:verify does next, from the ledger and GitHub (verify-plan.mjs's assess).
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parsePipelineSkills } from '../../plugins/factory/scripts/lib/doctor-core.mjs';
import { readDropped } from '../../plugins/factory/scripts/lib/dropped.mjs';
import { ghRun } from '../../plugins/factory/scripts/lib/gh.mjs';
import { decide, findingIssue } from '../../plugins/factory/scripts/lib/fix-loop.mjs';
import { PLUGIN_ROOT } from '../../plugins/factory/scripts/lib/plugin.mjs';
import { verifiedMarker } from '../../plugins/factory/scripts/lib/release-pr.mjs';
import {
  assess,
  deployBlockers,
  latestRelease,
  readFolder,
  timeLeft,
} from '../../plugins/factory/scripts/verify-plan.mjs';
import { cloud, removeClouds } from '../fixtures/gh-rest/cloud.mjs';
import { finding, STAGING } from './harness.mjs';

after(removeClouds);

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
  sentry: { ok: true, detail: 'a test error from staging reached Sentry', fix: '', warning: '' },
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
      warnings: [],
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
      /^Wait for sync-develop, .*: node "[^"]+gh\.mjs" run watch 8 --repo /,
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
    assert.match(
      plan({ ci: null }).detail,
      /ci never ran on develop abc1234.*Merge a PR into develop, which starts ci/,
    );
    const staging = plan({
      preview: { url: STAGING, ready: false, detail: 'staging runs 9999999' },
    });
    assert.equal(staging.next, 'blocked');
    assert.match(staging.detail, /staging runs 9999999.*Railway/);
    assert.equal(plan({ platforms: ['api'], preview: null }).next, 'verify');
  });

  it('reads Sentry once staging runs develop HEAD, for a web product only', () => {
    const unread = plan({ sentry: undefined });
    assert.equal(unread.next, 'read-sentry');
    assert.equal(unread.args, null);
    const behind = { url: STAGING, ready: false, detail: 'staging runs 9999999' };
    assert.equal(plan({ sentry: undefined, preview: behind }).next, 'blocked');
    const api = plan({ platforms: ['api'], preview: null, sentry: undefined });
    assert.equal(api.next, 'verify');
    assert.ok(!api.checks.some((c) => c.id === 'sentry'));
  });

  it('blocks on Sentry with one fix, or passes its warning on to the workflow', () => {
    const failed = { ok: false, detail: "Sentry isn't set up", fix: 'Set up it all.', warning: '' };
    const blocked = plan({ sentry: failed });
    assert.equal(blocked.next, 'blocked');
    assert.equal(blocked.args, null);
    assert.equal(blocked.detail, "Sentry isn't set up: Set up it all.");
    assert.deepEqual(
      blocked.checks.filter((c) => !c.ok).map((c) => c.id),
      ['sentry'],
    );
    const warning = 'sentry: the live test was skipped';
    const warned = plan({ sentry: { ok: true, detail: 'set up', fix: '', warning } });
    assert.equal(warned.next, 'verify');
    assert.deepEqual(warned.args?.warnings, [warning]);
  });

  it("never takes staging-sentry's own failure for the reason staging hasn't deployed", () => {
    const run = {
      databaseId: 2,
      workflowName: 'staging-sentry',
      status: 'completed',
      conclusion: 'failure',
      attempt: 1,
      url: 'https://github.com/o/r/actions/runs/2',
    };
    const rerun = { ...run, databaseId: 3, conclusion: 'success', attempt: 2 };
    assert.deepEqual(deployBlockers([run]), { failed: [], rerun: [] });
    assert.deepEqual(deployBlockers([rerun]), { failed: [], rerun: [] });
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
    const watch = plan({ stage: 'gate2', gate2: { pr: 41, merged: true }, ahead: 0 });
    assert.equal(watch.next, 'watch');
    assert.equal(watch.releasePr, 41);
    // Once it's published, a rebuilt ledger says released: what's next is what's new on develop.
    assert.equal(plan({ stage: 'released', gate2: { pr: 41, merged: true } }).next, 'verify');
    assert.equal(
      plan({ stage: 'operate', gate2: { pr: 41, merged: true }, ahead: 0 }).next,
      'nothing',
    );
    assert.equal(plan({ stage: 'gate2', gate2: { pr: 41, merged: false } }).next, 'verify');
  });

  it('watches a release that is run again, and lets a fix for a failed one go ahead', () => {
    const merged = { stage: 'gate2', gate2: { pr: 41, merged: true } };
    const next = (
      /** @type {Partial<import('../../plugins/factory/scripts/verify-plan.mjs').Facts>} */ more,
    ) => plan({ ...merged, ...more }).next;
    // Also while the ledger still has the block: its stage here is the one that the block interrupted.
    assert.equal(next({ releaseRun: 'running', pending: true }), 'watch');
    assert.equal(next({ releaseRun: 'done', pending: true }), 'watch');
    assert.equal(next({ releaseRun: 'none', ahead: 0, pending: false }), 'watch');
    // It failed, and nothing is there to replace it: say again what failed.
    assert.equal(next({ releaseRun: 'failed', ahead: 0, pending: false }), 'watch');
    const fix = { number: 50, title: 'Fix', labels: [{ name: 'factory:ready' }] };
    assert.equal(next({ releaseRun: 'failed', pending: false, openTasks: [fix] }), 'build');
    assert.equal(next({ releaseRun: 'failed', pending: true }), 'verify');
  });

  it("keeps waiting at Gate 2 after Verify's own version bump", () => {
    const body = `## Evidence\n- Staging: ${STAGING} (sha 9999999)\n`;
    const releasePr = { number: 41, url: '', body };
    assert.equal(plan({ releasePr, onlyBumped: true }).next, 'gate2');
    assert.equal(plan({ releasePr, onlyBumped: false }).next, 'verify');
  });

  it('a draft that describes develop is to be marked ready, once nothing is left to build', () => {
    const developSha = 'd'.repeat(40);
    const next = (/** @type {Record<string, any>} */ extra) => plan({ developSha, ...extra }).next;
    const old = `## Evidence\n- Staging: ${STAGING} (sha ${developSha.slice(0, 7)})\n`;
    const draft = (/** @type {string} */ body) => ({
      ...{ number: 41, url: '', body, isDraft: true },
    });
    const releasePr = draft(`${old}${verifiedMarker(developSha)}\n`);
    const result = plan({ developSha, releasePr });
    assert.deepEqual([result.next, result.ok, result.releasePr], ['ready', true, 41]);
    assert.equal(next({ releasePr, ahead: 0 }), 'ready');
    const before = draft(verifiedMarker('9'.repeat(40)));
    assert.equal(next({ releasePr: before, onlyBumped: true }), 'ready');
    assert.equal(next({ releasePr: before, onlyBumped: false }), 'verify');
    // release-ready.mjs goes by the marker alone, so a draft without one is verified again.
    assert.equal(next({ releasePr: draft(old) }), 'verify');
    // A fix that was filed made it a draft, and is built first.
    assert.equal(next({ releasePr, openTasks: [task(5, 'factory:ready')] }), 'build');
    assert.equal(next({ releasePr, openTasks: [task(5, 'factory:blocked')] }), 'blocked');
    // main has commits that develop lacks: those come into develop first, or the PR could conflict for ever.
    const behind = plan({ developSha, releasePr, mainAhead: 1 });
    assert.equal(behind.next, 'blocked');
    assert.equal(behind.checks.find((c) => !c.ok)?.id, 'develop-has-main');
    // Ready for review, it's at Gate 2, whoever pressed the button.
    assert.equal(next({ releasePr: { ...releasePr, isDraft: false } }), 'gate2');
  });

  it('checks the guard before anything else, even a merged release PR', () => {
    const unguarded = plan({
      guard: { ok: false, detail: "this folder isn't a git checkout" },
      stage: 'gate2',
      gate2: { pr: 41, merged: true },
    });
    assert.equal(unguarded.next, 'blocked');
    assert.deepEqual(
      unguarded.checks.map((c) => c.id),
      ['guard'],
    );
  });

  it('in a cloud session, names the one setting or deploy to fix, whichever is the cause', () => {
    const rerun = { databaseId: 1, workflowName: 'ci', status: 'completed', conclusion: 'success' };
    const fix = (/** @type {string | undefined} */ problem, attempt = 1, cloudy = true) => {
      const preview = { url: STAGING, ready: false, detail: 'HTTP 404', problem };
      const developRuns = [{ ...rerun, attempt, url: 'x' }];
      return plan({ preview, developRuns, cloud: cloudy }).checks.find((c) => c.id === 'staging')
        ?.fix;
    };
    assert.match(fix('address') ?? '', /^Set STAGING_URL/);
    assert.match(fix('address', 2) ?? '', /^In Railway, redeploy/);
    assert.match(fix('wrong-address', 2) ?? '', /^Set STAGING_URL/);
    assert.match(fix('network', 2) ?? '', /Network access, allow/);
    assert.match(fix(undefined) ?? '', /deploy logs in Railway/);
    assert.match(fix('address', 1, false) ?? '', /deploy logs in Railway/);
  });

  it('uses the devtools sweep only when the repo configures it', () => {
    assert.equal(plan({ devtools: true }).args?.devtools, true);
  });
});

describe('verify-plan assess, for a product with drawn screens', () => {
  const files = ['spec/design/list.html', 'spec/design/list.png'];
  const design = { folder: '/d', screens: [{ id: 'list', states: [{ state: 'in-use', files }] }] };

  it('gives the workflow the design, and changes nothing for a product without one', () => {
    assert.deepEqual(plan({ design }).args?.design, design);
    const before = plan();
    assert.deepEqual(plan({ design: null }), before);
    assert.ok(!('design' in (before.args ?? {})));
    assert.ok(!before.checks.some((c) => c.id === 'design'));
  });

  it('gives it the controls, and leaves out and names those that the owner dropped', () => {
    const controls = ['open', 'sold'].map((id) => ({
      ...{ control: `list.${id}`, screen: 'list', does: id },
    }));
    const { args } = plan({ design, controls });
    assert.deepEqual(args?.controls, controls);
    assert.ok(!('dropped' in (args ?? {})));
    const comment = 'https://github.com/o/r/pull/41#issuecomment-9';
    const dropped = [{ control: 'list.sold', does: 'sold', issue: 12, comment }];
    const less = plan({ design, controls, drops: { dropped, warnings: ['#13 says'] } }).args;
    assert.deepEqual(less?.controls, controls.slice(0, 1));
    assert.deepEqual(less?.dropped, dropped);
    assert.deepEqual(less?.warnings, ['#13 says']);
    for (const key of ['controls', 'dropped']) assert.ok(!(key in (plan().args ?? {})));
  });

  it('blocks on a design that cannot be read, before it waits for anything', () => {
    const problem = 'spec/design/list.png is missing';
    for (const more of [{}, { ci: undefined, preview: undefined }]) {
      const { ok, next, args, checks } = plan({ design: { problem }, ...more });
      assert.deepEqual([ok, next, args], [false, 'blocked', null]);
      const check = checks.at(-1);
      assert.equal(check?.id, 'design');
      assert.match(check?.detail ?? '', /can't be read: spec\/design\/list\.png is missing/);
      assert.match(check?.fix ?? '', /in a PR into develop that you merge yourself/);
    }
  });
});

describe('readDropped', () => {
  const at = (/** @type {number} */ pr, id = 1) =>
    `https://github.com/o/r/pull/${pr}#issuecomment-${id}`;
  const controls = ['list.sold', 'list.open', 'panel.save'].map((control) => ({
    ...{ control, screen: control.split('.')[0], does: control },
  }));
  const screens = ['list', 'panel'].map((id) => ({
    id,
    states: [
      { state: 'in-use', files: [`spec/design/${id}.html`, `spec/design/${id}.png`] },
      { state: 'failed', files: [`spec/design/${id}.failed.html`] },
    ],
  }));
  const release = { base: { ref: 'main' }, labels: [{ name: 'factory:release' }] };
  const changed = (/** @type {string} */ date) => [{ commit: { committer: { date } } }];
  const [BEFORE, MADE, ISSUE, AFTER] = ['15T10', '16T09', '16T10', '18T10'].map(
    (when) => `2026-12-${when}:00:00Z`,
  );
  /** What is read of one issue for each marker, all built. @param {string[]} markers @param {Record<string, any>} [more] */
  const read = (markers, more = {}) => {
    const numbers = markers.map((_, i) => 12 + i);
    const gh = cloud({
      '/issues': numbers.map((number, i) => ({
        ...{ id: number, number, title: 'x', state: 'closed', state_reason: 'completed' },
        ...{ labels: [{ name: 'factory:task' }], created_at: ISSUE },
        body: `<!-- factory:task v1 key=x ${markers[i]} -->\n`,
      })),
      '/pulls': numbers.map((number) => ({
        ...{ id: number, number: number + 100, state: 'closed', labels: [] },
        ...{
          body: `Closes #${number}`,
          merged_at: ISSUE,
          html_url: 'https://github.com/o/r/pull/9',
        },
        head: { ref: `feat/${number}-x`, repo: { full_name: 'o/r' } },
        base: { ref: 'develop', repo: { full_name: 'o/r' } },
      })),
      '/pulls/41': release,
      '/issues/comments/1': {
        ...{ html_url: at(41), author_association: 'OWNER', body: 'Leave it out' },
        ...{ created_at: MADE, updated_at: MADE },
      },
      '/commits': changed(BEFORE),
      ...more,
    });
    const names = ['FACTORY_GH_BIN', 'FACTORY_GH_REST', 'FACTORY_GH_ANSWERS', 'FACTORY_GH_LOG'];
    const old = names.map((name) => /** @type {const} */ ([name, process.env[name]]));
    for (const name of names) process.env[name] = gh.env[name];
    try {
      const { dropped, warnings } = readDropped('o/r', SHA, controls, screens);
      return { names: dropped.map((d) => d.control), said: warnings.join('\n') };
    } finally {
      for (const [name, value] of old)
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  };
  const SOLD = `drops=list.sold comment=${at(41)}`;

  it('takes only a comment on a release PR', () => {
    assert.deepEqual(read([SOLD]), { names: ['list.sold'], said: '' });
    for (const pull of [
      { ...release, base: { ref: 'develop' } },
      { ...release, labels: [{ name: 'factory:spec' }] },
      { status: 404, body: { message: 'Not Found' } },
    ]) {
      const { names, said } = read([SOLD], { '/pulls/41': pull });
      assert.deepEqual(names, []);
      assert.match(said, /#12 .*list\.sold, .*still expected: .*on #41, which isn't a release PR/);
    }
  });

  it("ends a drop when a page of that control's screen changed after the comment", () => {
    const both = `drops=list.sold,panel.save comment=${at(41)}`;
    assert.deepEqual(read([both]).names, ['list.sold', 'panel.save']);
    for (const page of ['list', 'list.failed']) {
      const more = { [`/commits?path=spec/design/${page}.html`]: changed(AFTER) };
      const { names, said } = read([both], more);
      assert.deepEqual(names, ['panel.save'], "the other screen's page is as it was");
      assert.match(
        said,
        /^#12 .*list\.sold, .*still expected: its screen's page was changed after/,
      );
    }
    // Dropped once more since.
    const again = at(41, 2);
    const { names, said } = read([both, `drops=list.sold comment=${again}`], {
      '/commits?path=spec/design/list.html': changed('2026-12-16T09:30:00Z'),
      '/issues/comments/2': {
        ...{ html_url: again, author_association: 'OWNER', body: 'Again' },
        ...{ created_at: '2026-12-16T09:45:00Z', updated_at: '2026-12-16T09:45:00Z' },
      },
    });
    assert.deepEqual([names.sort(), said], [['list.sold', 'panel.save'], '']);
  });

  it('does not count a comment that was edited after the issue was made', () => {
    const comment = { html_url: at(41), author_association: 'OWNER', body: 'Keep it' };
    const edited = { '/issues/comments/1': { ...comment, created_at: MADE, updated_at: AFTER } };
    const { names, said } = read([SOLD], edited);
    assert.deepEqual(names, []);
    assert.match(said, /list\.sold, .*changed after the issue was made/);
  });

  it('reads a list with spaces, and warns for a name that the design does not have', () => {
    const spaced = read([`drops=list.sold, list.open comment=${at(41)}`]);
    assert.deepEqual(spaced, { names: ['list.sold', 'list.open'], said: '' });
    for (const name of ['sold', 'list.Sold']) {
      const { names, said } = read([`drops=${name} comment=${at(41)}`]);
      assert.deepEqual(names, []);
      assert.match(
        said,
        new RegExp(`#12 drops ${name}, and the design has no control of that name`),
      );
    }
    // Gone because the screen was drawn again.
    const redrawn = { '/commits?path=spec/design/list.html': changed(AFTER) };
    assert.equal(read([`drops=list.old comment=${at(41)}`], redrawn).said, '');
  });
});

describe('verify-plan assess, for a mobile product', () => {
  const url = 'https://github.com/o/r/actions/runs/7';
  const flows = [{ platform: 'ios', name: 'home', ok: true, screens: ['home'], errors: 0 }];
  const app = { url, ready: true, detail: '1 flow passed on ios', flows };
  const warning = 'sentry: no test error was sent';
  const mobile = {
    ...{ platforms: ['mobile'], preview: null, app },
    sentry: { ok: true, detail: 'Sentry', fix: '', warning },
  };

  it('gives the workflow the preview in place of staging', () => {
    const result = plan(mobile);
    assert.equal(result.next, 'verify');
    const args = /** @type {any} */ (result.args);
    assert.deepEqual([args.platform, args.preview], ['mobile', { url, flows }]);
    assert.ok(!('stagingUrl' in args));
    assert.deepEqual(args.warnings, [warning]);
    assert.deepEqual(
      result.checks.map((c) => c.id),
      [
        'guard',
        'gate1',
        'blocked-issues',
        'develop-has-main',
        'skills',
        'develop-ci',
        'preview',
        'sentry',
      ],
    );
    assert.equal(plan({ ...mobile, sentry: undefined }).next, 'read-sentry');
  });

  it('blocks with a fix when the preview is not ready or not readable', () => {
    for (const [bad, detail, fix] of /** @type {const} */ ([
      [
        { ...app, ready: false, detail: 'ios: no flow ran' },
        /ios: no flow ran/,
        /runs\/7.*PR into develop/,
      ],
      [
        { ...app, url: '', ready: false, detail: 'no run' },
        /no run/,
        /mobile-preview\.yml is on develop/,
      ],
      [
        { ...app, url: '', ready: false, unread: true, detail: 'HTTP 502' },
        /HTTP 502/,
        /Once GitHub can be read/,
      ],
      [null, /not read/, /Once GitHub/],
    ])) {
      const result = plan({ ...mobile, app: bad });
      assert.equal(result.next, 'blocked');
      assert.equal(result.args, null);
      const check = result.checks.find((c) => !c.ok);
      assert.equal(check?.id, 'preview');
      assert.match(check?.detail ?? '', detail);
      assert.match(check?.fix ?? '', fix);
      assert.doesNotMatch(result.detail, /staging|Railway/i);
    }
    const red = { ...facts().ci, conclusion: 'failure' };
    assert.equal(plan({ ...mobile, ci: red, app: null }).checks.at(-1)?.id, 'develop-ci');
  });

  it('has Verify judge a flow that failed, and tells what else stopped the preview', () => {
    const failed = [{ ...flows[0], ok: false }];
    const detail = 'ios: the flow home failed';
    const bad = { ...app, ready: false, detail, flows: failed };
    const result = plan({ ...mobile, app: { ...bad, cause: 'flows' } });
    assert.equal(result.next, 'verify');
    assert.deepEqual(/** @type {any} */ (result.args).preview.flows, failed);
    assert.equal(plan({ ...mobile, app: bad }).next, 'blocked');

    const machine = plan({ ...mobile, app: { ...app, ready: false, cause: 'machine' } });
    assert.equal(machine.next, 'blocked');
    assert.match(machine.detail, /Nothing is wrong with the app.*try once more by itself/);
    const old = plan({ ...mobile, app: { ...app, ready: false, cause: 'moved' } });
    assert.match(old.detail, /To look at the new commit, run \/factory:verify again/);
    assert.doesNotMatch(old.detail, /re-run the failed jobs/);
  });

  it('knows its release PR by the Preview line', () => {
    const body = `## Evidence\n- Preview: ${url} (sha ${SHA.slice(0, 7)})\n`;
    const releasePr = { number: 9, url: 'x', body };
    assert.equal(plan({ ...mobile, releasePr }).next, 'gate2');
    assert.equal(plan({ ...mobile, releasePr, developSha: 'f'.repeat(40) }).next, 'verify');
  });
});

describe('verify-plan assess, for an extension', () => {
  const folder = { ready: true, path: '.factory/preview/x', dist: 'C:/p/dist', detail: 'built' };
  const extension = { platforms: ['extension'], preview: null, sentry: undefined, folder };

  it('gives the workflow the preview folder, and reads no Sentry', () => {
    const result = plan(extension);
    assert.equal(result.next, 'verify');
    const args = /** @type {any} */ (result.args);
    const { path, dist } = folder;
    assert.deepEqual([args.platform, args.preview], ['extension', { path, dist }]);
    assert.ok(!('stagingUrl' in args));
    assert.deepEqual(
      result.checks.map((c) => c.id),
      ['guard', 'gate1', 'blocked-issues', 'develop-has-main', 'skills', 'develop-ci', 'preview'],
    );
    assert.doesNotMatch(JSON.stringify(result), /staging|sentry|railway|store|testers/i);
  });

  it("always warns that the live site wasn't tested, and how to try the build", () => {
    const [warning, ...more] = /** @type {any} */ (plan(extension).args).warnings;
    assert.deepEqual(more, []);
    assert.match(warning, /live site wasn't tested/);
    assert.ok(warning.includes(facts().ci.url), "the run of ci that has develop's build");
    assert.match(warning, /profile made for this.*same ID.*settings.*Edge too/);
    const ci = readFileSync(
      join(PLUGIN_ROOT, 'templates/extension/.github/workflows/ci.yml'),
      'utf8',
    );
    assert.match(ci, /name: extension\n/);
    assert.match(ci, /retention-days: 14\n/);
  });

  it("blocks with a fix when the build isn't ready, or wasn't read, and only after ci", () => {
    for (const bad of [undefined, { ...folder, ready: false, detail: 'the build failed' }]) {
      const result = plan({ ...extension, folder: bad });
      assert.deepEqual([result.next, result.args], ['blocked', null]);
      const check = result.checks.find((c) => !c.ok);
      assert.equal(check?.id, 'preview');
      assert.match(check?.detail ?? '', bad ? /the build failed/ : /not read/);
      assert.match(check?.fix ?? '', /fix it in a PR into develop.*\/factory:verify again/);
      assert.doesNotMatch(result.detail, /staging|sentry|railway/i);
    }
    const red = { ...facts().ci, conclusion: 'failure' };
    const stopped = plan({ ...extension, ci: red, folder: undefined });
    assert.equal(stopped.checks.at(-1)?.id, 'develop-ci');
  });

  it('takes only a clear answer about this commit for ready', () => {
    const said = { ...folder, kind: 'folder', url: '', sha: SHA };
    const read = (/** @type {any} */ json, status = 0) =>
      readFolder({ status, stdout: JSON.stringify(json), stderr: '' }, SHA);
    assert.deepEqual(read(said), folder);
    assert.deepEqual(read({ ...said, ready: false, detail: 'no Chromium' }, 1), {
      ...{ ready: false, path: '', dist: '', detail: 'no Chromium' },
    });
    for (const bad of [{ ...said, sha: 'f'.repeat(40) }, { ...said, dist: '' }, null, {}])
      assert.equal(read(bad).ready, false);
    assert.equal(read(said, 1).ready, false);
    const broken = readFolder({ status: 2, stdout: '', stderr: "x isn't a commit\nusage" }, SHA);
    assert.deepEqual(
      [broken.ready, broken.detail],
      [false, "it couldn't be checked (x isn't a commit)"],
    );
  });

  it('knows its release PR by the Preview line', () => {
    const line = `- Preview: built from \`develop\` and run in Chromium (sha ${SHA.slice(0, 7)})`;
    const releasePr = { number: 9, url: 'x', body: `## Evidence\n${line}\n` };
    assert.equal(plan({ ...extension, releasePr }).next, 'gate2');
    assert.equal(plan({ ...extension, releasePr, developSha: 'f'.repeat(40) }).next, 'verify');
  });
});

describe('verify-plan.mjs', () => {
  it('outside the product checkout: blocked on the guard, without reading GitHub', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-verify-plan-'));
    try {
      const bin = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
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

  /**
   * A product checkout with a guard, a ledger, an origin and every skill, and a way to run
   * verify-plan.mjs in it. Runs async: the staging stub lives in this process.
   * @param {string} stub the gh stand-in, relative to this file
   * @param {(product: { dir: string, sha: string, origin: string, git: (...args: string[]) => string, ledger: (...args: string[]) => void, plan: (env?: Record<string, string>, folder?: string, args?: string[]) => Promise<{ code: number, json: any, text: string }> }) => Promise<void>} use
   */
  async function withProduct(stub, use, platforms = 'web') {
    const dir = mkdtempSync(join(tmpdir(), 'factory-verify-plan-'));
    try {
      const bin = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
      const product = join(dir, 'product');
      const env = {
        ...process.env,
        CLAUDE_CONFIG_DIR: join(dir, 'claude'),
        CLAUDE_PROJECT_DIR: product,
        FACTORY_DIR: join(product, '.factory'),
        FACTORY_GH_BIN: fileURLToPath(new URL(stub, import.meta.url)),
        GH_STUB_DIR: dir,
      };
      const pipeline = join(PLUGIN_ROOT, 'skills', '_shared', 'pipeline.md');
      const installPath = join(dir, 'claude', 'plugins', 'cache', 'agent-skills');
      for (const { namespace, skill } of parsePipelineSkills(readFileSync(pipeline, 'utf8'))) {
        if (namespace !== 'agent-skills') continue;
        mkdirSync(join(installPath, 'skills', skill), { recursive: true });
        writeFileSync(join(installPath, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\n---\n`);
      }
      const name = 'agent-skills@addy-agent-skills';
      const plugins = { [name]: [{ scope: 'user', installPath, version: '1.0.0' }] };
      writeFileSync(
        join(dir, 'claude', 'plugins', 'installed_plugins.json'),
        JSON.stringify({ version: 2, plugins }),
      );
      writeFileSync(
        join(dir, 'claude', 'settings.json'),
        JSON.stringify({ enabledPlugins: { [name]: true } }),
      );
      // The guard check reads the repo's name from the end of origin's address.
      const origin = join(dir, 'github.com', 'o', 'r.git').replaceAll('\\', '/');
      mkdirSync(join(product, '.factory', 'hooks'), { recursive: true });
      mkdirSync(join(product, '.claude'));
      writeFileSync(join(product, '.factory', 'hooks', 'guard.mjs'), '');
      writeFileSync(join(product, '.claude', 'settings.json'), '".factory/hooks/guard.mjs"');
      const git = (/** @type {string[]} */ ...args) => {
        const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
        const out = spawnSync('git', [...who, ...args], { encoding: 'utf8', cwd: product });
        assert.equal(out.status, 0, out.stderr);
        return out.stdout.trim();
      };
      git('init', '-q', '--bare', origin);
      git('init', '-q', '-b', 'main');
      git('remote', 'add', 'origin', origin);
      git('commit', '-q', '--allow-empty', '-m', 'start');
      git('tag', 'v0.1.0');
      git('push', '-q', 'origin', 'main', 'v0.1.0');
      writeFileSync(join(product, 'sentry.config.json'), '{"dsn":"https://key@sentry.invalid/1"}');
      git('add', 'sentry.config.json');
      git('commit', '-q', '-m', 'work');
      git('push', '-q', 'origin', 'main:develop');
      const ledger = (/** @type {string[]} */ ...args) => {
        const command = [join(bin, 'ledger.mjs'), ...args];
        const out = spawnSync(process.execPath, command, { encoding: 'utf8', cwd: product, env });
        assert.equal(out.status, 0, out.stderr);
      };
      ledger('init', '--product', 'demo', '--repo', 'o/r', '--platforms', platforms);
      ledger('gate', 'gate1', 'passed', '--pr', '3');
      await use({
        ...{ dir, origin, git, ledger },
        sha: git('rev-parse', 'HEAD'),
        plan: (extra = {}, folder = '', args = []) =>
          new Promise((resolve) => {
            execFile(
              process.execPath,
              [join(bin, 'verify-plan.mjs'), '--interval', '1', ...args],
              { cwd: join(product, folder), env: { ...env, ...extra } },
              (err, stdout, stderr) =>
                resolve({
                  code: err ? Number(err.code) : 0,
                  json: JSON.parse(stdout),
                  text: `${stdout}${stderr}`,
                }),
            );
          }),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  it('exits 4 without args when the previous release cannot be read or dated', async () => {
    await withProduct('../build/gh-stub.mjs', async ({ dir, plan }) => {
      for (const releases of [
        [{ tagName: 'v0.1.0', isDraft: false, publishedAt: null }],
        'not a list',
      ]) {
        writeFileSync(join(dir, 'state.json'), JSON.stringify({ issues: [], prs: [], releases }));
        const { code, json, text } = await plan();
        assert.equal(code, 4, text);
        assert.equal(json.next, 'blocked');
        assert.equal(json.args, undefined);
      }
    });
  });

  it("tells Verify's version bump from any other change to develop", async () => {
    await withProduct('./gh-sentry-stub.mjs', async ({ dir, git, plan, sha: start }) => {
      const product = join(dir, 'product');
      /** @param {Record<string, any>} json @param {string} [file] */
      const commit = (json, file) => {
        writeFileSync(join(product, 'package.json'), JSON.stringify(json));
        if (file) writeFileSync(join(product, file), JSON.stringify(json));
        git('add', 'package.json', ...(file ? [file] : []));
        git('commit', '-q', '-m', 'x');
        git('push', '-q', 'origin', 'HEAD:develop');
        return git('rev-parse', 'HEAD');
      };
      assert.ok(start);
      const verified = commit({ version: '0.1.0', dependencies: { a: '1' } });
      const body = `## Evidence\n- Staging: https://x.example (sha ${verified.slice(0, 7)})\n`;
      const next = async (/** @type {Record<string, unknown>} */ more = {}) => {
        const pr = { number: 41, url: 'u', body, base: 'main', head: 'develop', state: 'OPEN' };
        const prs = [{ ...pr, ...more }];
        const state = { variables: [], secrets: [], releases: [], issues: [], runs: [], prs };
        writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
        return (await plan({ STAGING_URL: '' }, '', ['--ci-timeout', '0'])).json.next;
      };
      commit({ version: '0.2.0', dependencies: { a: '1' } }, 'CHANGELOG.md');
      assert.equal(await next(), 'gate2');
      assert.equal(await next({ isDraft: true, body: verifiedMarker(verified) }), 'ready');
      commit({ version: '0.2.0', dependencies: { a: '2' } });
      assert.equal(await next(), 'blocked', 'no ci: it went on to verify again');
      commit({ version: '0.2.0', dependencies: { a: '1' } }, 'app.js');
      assert.equal(await next(), 'blocked');
    });
  });

  it('starts over with the new commit when develop moves on while it waits', async () => {
    await withProduct('./gh-sentry-stub.mjs', async ({ dir, origin, git, plan, sha }) => {
      git('commit', '-q', '--allow-empty', '-m', 'newer');
      const newer = git('rev-parse', 'HEAD');
      git('push', '-q', 'origin', 'HEAD:refs/heads/next');
      const state = {
        variables: [],
        secrets: [],
        releases: [],
        issues: [],
        runs: [],
        ciSha: newer,
      };
      writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
      // The first look at ci comes with a push to develop.
      const gh = join(dir, 'gh.mjs');
      const stub = fileURLToPath(new URL('./gh-sentry-stub.mjs', import.meta.url));
      writeFileSync(
        gh,
        `import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args.includes('ci.yml'))
  spawnSync('git', ['--git-dir', ${JSON.stringify(origin)}, 'update-ref', 'refs/heads/develop', '${newer}']);
const out = spawnSync(process.execPath, [${JSON.stringify(stub)}, ...args], { encoding: 'utf8' });
process.stdout.write(out.stdout);
process.stderr.write(out.stderr);
process.exitCode = out.status ?? 1;
`,
      );
      const env = { STAGING_URL: '', FACTORY_GH_BIN: gh };
      const { json, text } = await plan(env, '', ['--ci-timeout', '0', '--staging-timeout', '0']);
      assert.match(text, /develop has a newer commit: starting over/);
      const ci = json.checks.find((/** @type {any} */ c) => c.id === 'develop-ci');
      assert.ok(ci.ok, text);
      assert.match(ci.detail, new RegExp(newer.slice(0, 7)));
      assert.ok(!ci.detail.includes(sha.slice(0, 7)));
    });
  });

  it('gets as far in a cloud session, or stops with the one setting to change', async () => {
    let sha = '';
    const staging = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', sha }));
    });
    // The session's proxy, which allows no other host.
    staging.on('connect', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
    await new Promise((resolve) => staging.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (staging.address());
    const here = `http://127.0.0.1:${port}`;
    const HOST = 'app-staging-1a2b.up.railway.app';
    const PROXY = 'Access to this GitHub Actions path is not permitted through this proxy.';
    const refused = { status: 403, body: { message: PROXY } };
    try {
      await withProduct('./gh-sentry-stub.mjs', async (product) => {
        sha = product.sha;
        const ci = { databaseId: 1, headSha: sha, status: 'completed', conclusion: 'success' };
        const answers = {
          '/releases': [{ tag_name: 'v0.1.0', draft: false, published_at: '2026-12-01T00:00:00Z' }],
          '/user': { login: 'octo' },
          '/pulls': [],
          '/issues': [],
          '/actions/variables': refused,
          '/actions/variables/STAGING_URL': refused,
          '/actions/secrets': refused,
          '/deployments': [],
          runs: [
            { has: 'ci.yml', stdout: [{ ...ci, url: 'https://github.com/o/r/actions/runs/1' }] },
            { has: '--commit', stdout: [] },
          ],
        };
        /** @param {Record<string, any>} [more] @param {Record<string, string>} [env] @param {string[]} [args] */
        const plan = async (more = {}, env = {}, args = []) => {
          const gh = cloud({ ...answers, ...more });
          const session = Object.fromEntries(
            Object.entries(gh.env).filter(([name]) => name.startsWith('FACTORY_GH_')),
          );
          const out = await product.plan({ STAGING_URL: '', ...session, ...env }, '', args);
          assert.deepEqual(gh.writes(), []);
          return out;
        };

        const ready = await plan({}, { STAGING_URL: here });
        assert.equal(ready.json.next, 'verify', ready.text);
        assert.equal(ready.json.args.stagingUrl, here);
        assert.match(ready.json.args.warnings.join(), /can't read whether Sentry is set up/);

        const one = (/** @type {any} */ json) =>
          json.checks.filter((/** @type {any} */ c) => !c.ok).map((/** @type {any} */ c) => c.fix);
        const none = await plan();
        assert.equal(none.json.next, 'blocked', none.text);
        assert.equal(one(none.json).length, 1);
        assert.match(one(none.json)[0], /^Set STAGING_URL .* cloud environment/);

        // Another product's staging answers just like this one's.
        sha = 'f'.repeat(40);
        const at = { STAGING_URL: here };
        const other = await plan({}, at, ['--staging-timeout', '0']);
        assert.match(other.json.detail, /runs commit fffffff, which o\/r doesn't have/);
        assert.match(one(other.json)[0], /^Set STAGING_URL /);
        const older = await plan({ [`/commits/${sha}`]: { sha } }, at, ['--staging-timeout', '0']);
        assert.match(one(older.json)[0], /look at the staging deploy logs in Railway/);

        const network = { HTTPS_PROXY: here, https_proxy: here, NO_PROXY: '', no_proxy: '' };
        const status = { state: 'success', environment_url: `https://${HOST}` };
        const blocked = await plan(
          {
            '/deployments': [{ id: 1, environment: 'staging' }],
            '/deployments/1/statuses': [status],
          },
          network,
        );
        assert.equal(blocked.json.next, 'blocked', blocked.text);
        assert.equal(one(blocked.json).length, 1);
        assert.match(one(blocked.json)[0], new RegExp(`Network access, allow ${HOST}, then`));

        // Said in the session only: posted on GitHub, the same text doesn't name the host.
        const posted = cloud({ 'POST /issues/5/comments': { html_url: 'x' } });
        const args = ['issue', 'comment', '5', '--repo', 'o/r', '--body', blocked.json.detail];
        ghRun(args, { env: posted.env });
        const sent = JSON.stringify(posted.writes());
        assert.match(sent, /STAGING_URL/);
        assert.doesNotMatch(sent, /railway\.app/);
      });
    } finally {
      staging.close();
    }
  });

  it("takes ci's wait out of the mobile preview's", () => {
    assert.equal(timeLeft(6600, 0), 6600);
    assert.equal(timeLeft(6600, 30 * 60_000), 4800);
    assert.equal(timeLeft(60, 90_000), 0);
  });

  it("reads a mobile product's preview run, in a cloud session, and blocks when it can't", async () => {
    const use = async (/** @type {any} */ product) => {
      const { sha } = product;
      const home = { platform: 'ios', name: 'home', ok: true, screens: ['home'], errors: 0 };
      const settings = {
        ...{ name: 'demo', owner: 'o', factoryRepo: 'o/factory', platforms: ['mobile'] },
        mobile: { id: 'com.example.demo', stores: ['ios'], expoProject: '', ascApp: '' },
      };
      const run = {
        id: 7,
        run_number: 1,
        head_sha: sha,
        status: 'completed',
        conclusion: 'success',
      };
      const url = 'https://github.com/o/r/actions/runs/7';
      const line = `factory:preview ${JSON.stringify({ platform: 'ios', sha, flows: [home] })}`;
      const ci = { databaseId: 1, headSha: sha, status: 'completed', conclusion: 'success' };
      const answers = {
        ...{ '/releases': [], '/user': { login: 'octo' }, '/pulls': [], '/issues': [] },
        '/actions/workflows/mobile-preview.yml/runs': {
          workflow_runs: [{ ...run, html_url: url }],
        },
        '/actions/runs/7/jobs': { jobs: [{ id: 3, name: 'ios', conclusion: 'success' }] },
        '/actions/jobs/3/logs': { text: line },
        '/contents/.factory/product.json': {
          content: Buffer.from(JSON.stringify(settings)).toString('base64'),
        },
        runs: [
          { has: 'ci.yml', stdout: [{ ...ci, url: 'https://github.com/o/r/actions/runs/1' }] },
        ],
      };
      const plan = (/** @type {Record<string, any>} */ more = {}) => {
        const gh = cloud({ ...answers, ...more });
        const session = Object.entries(gh.env).filter(([name]) => name.startsWith('FACTORY_GH_'));
        return product.plan(Object.fromEntries(session), '', ['--preview-timeout', '0']);
      };
      const ready = await plan();
      assert.equal(ready.json.next, 'verify', ready.text);
      assert.deepEqual(ready.json.args.preview, { url, flows: [home] });
      assert.match(ready.json.args.warnings.join(), /no test error was sent/);

      const other = line.replace(sha, 'f'.repeat(40));
      const wrong = await plan({ '/actions/jobs/3/logs': { text: other } });
      assert.deepEqual([wrong.code, wrong.json.next], [1, 'blocked'], wrong.text);
      assert.match(wrong.json.detail, /the app that ran was fffffff, not this commit/);
      const unread = await plan({ '/actions/runs/7/jobs': { status: 502, body: {} } });
      assert.deepEqual([unread.code, unread.json.next], [1, 'blocked'], unread.text);
      assert.match(unread.json.detail, /couldn't be checked.*Once GitHub can be read/);
      const none = { '/actions/workflows/mobile-preview.yml/runs': { status: 404, body: {} } };
      assert.match(
        (await plan(none)).json.detail,
        /Check that .*mobile-preview\.yml is on develop/,
      );
      const going = { workflow_runs: [{ ...run, html_url: url, status: 'in_progress' }] };
      const slow = await plan({ '/actions/workflows/mobile-preview.yml/runs': going });
      assert.match(slow.json.detail, /gave up after.*Once it finishes/);
      const broken = { content: Buffer.from('{').toString('base64') };
      const settled = await plan({ '/contents/.factory/product.json': broken });
      assert.match(settled.json.detail, /Correct \.factory\/product\.json/);
    };
    await withProduct('./gh-sentry-stub.mjs', use, 'mobile');
  });

  it("reads the drawn screens of develop, not the checkout's, and stops when it can't", async () => {
    await withProduct('./gh-sentry-stub.mjs', async ({ dir, git, plan }) => {
      const state = { variables: [], secrets: [], releases: [], issues: [], runs: [] };
      writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
      const product = join(dir, 'product');
      const at = async () => {
        const { json } = await plan({ STAGING_URL: '' }, '', ['--ci-timeout', '0']);
        return [json.next, json.checks.at(-1).id, json.detail];
      };
      const [, without] = await at();
      assert.equal(without, 'develop-ci', 'without a design it goes on');

      git('switch', '-q', '-c', 'design');
      const folder = join(product, 'spec', 'design');
      mkdirSync(folder, { recursive: true });
      const states = {
        'first-use': null,
        'in-use': 'list.html',
        'nothing-found': null,
        failed: null,
      };
      const why = { 'first-use': 'same', 'nothing-found': 'no search', failed: 'it loads nothing' };
      const screens = { screens: [{ id: 'list', title: 'List', states, why }] };
      writeFileSync(join(folder, 'screens.json'), JSON.stringify(screens));
      writeFileSync(join(folder, 'list.html'), '<h1>List</h1>');
      const push = () => {
        git('add', 'spec');
        git('commit', '-q', '-m', 'design');
        git('push', '-q', 'origin', 'HEAD:develop');
        git('switch', '-q', 'main');
        assert.ok(!existsSync(folder), 'the checkout has no design');
      };
      push();
      const [next, check, detail] = await at();
      assert.deepEqual([next, check], ['blocked', 'design']);
      assert.match(detail, /spec\/design\/list\.png is missing/);

      git('switch', '-q', 'design');
      writeFileSync(join(folder, 'list.png'), 'a picture');
      push();
      assert.equal((await at())[1], 'develop-ci', 'it went on to wait for ci');

      git('switch', '-q', 'design');
      writeFileSync(join(folder, 'list.html'), '<button>Sort</button>');
      push();
      const [still, which, why2] = await at();
      assert.deepEqual([still, which], ['blocked', 'design']);
      assert.match(why2, /list\.html: its <button> has no data-control/);
    });
  });

  it("gives the workflow develop's controls, without those that the owner dropped", async () => {
    const staging = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', sha }));
    });
    let sha = '';
    await new Promise((resolve) => staging.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (staging.address());
    const at = (/** @type {number} */ id) => `https://github.com/o/r/pull/41#issuecomment-${id}`;
    const IDS = ['open', 'sold', 'stranger', 'missing', 'ongoing', 'unmerged', 'reply', 'planned'];
    try {
      await withProduct('./gh-sentry-stub.mjs', async ({ dir, git, plan }) => {
        const folder = join(dir, 'product', 'spec', 'design');
        mkdirSync(folder, { recursive: true });
        // Broken only where a copy breaks a long line, so these must come from the page itself.
        const does = (/** @type {string} */ id) => `${id} ${'}x'.repeat(300)}`;
        const buttons = IDS.map((id) => `<button data-control="${id}" data-does="${does(id)}">`);
        writeFileSync(join(folder, 'list.html'), buttons.join(''));
        writeFileSync(join(folder, 'list.png'), 'a picture');
        const states = {
          'first-use': null,
          'in-use': 'list.html',
          'nothing-found': null,
          failed: null,
        };
        const why = { 'first-use': 'a', 'nothing-found': 'b', failed: 'c' };
        const screens = [{ id: 'list', title: 'List', states, why }];
        writeFileSync(join(folder, 'screens.json'), JSON.stringify({ screens }));
        git('add', 'spec');
        git('commit', '-q', '-m', 'design');
        git('push', '-q', 'origin', 'HEAD:develop');
        sha = git('rev-parse', 'HEAD');

        const issue = (
          /** @type {number} */ number,
          /** @type {string} */ id,
          /** @type {number} */ comment,
          more = {},
        ) => ({
          ...{ id: number, number, title: id, state: 'closed', state_reason: 'completed' },
          ...{ labels: [{ name: 'factory:task' }], created_at: '2026-12-16T10:00:00Z' },
          body: `<!-- factory:task v1 key=x drops=list.${id} comment=${at(comment)} -->\n## Goal\n`,
          ...more,
        });
        const pull = (/** @type {number} */ number, merged = true) => ({
          ...{
            id: number,
            number: number + 100,
            state: 'closed',
            labels: [],
            body: `Closes #${number}`,
          },
          merged_at: merged ? '2026-12-17T10:00:00Z' : null,
          html_url: `https://github.com/o/r/pull/${number + 100}`,
          head: { ref: `feat/${number}-x`, repo: { full_name: 'o/r' } },
          base: { ref: 'develop', repo: { full_name: 'o/r' } },
        });
        const comment = (/** @type {number} */ id, by = 'OWNER', body = 'Leave it out') => ({
          [`/issues/comments/${id}`]: {
            ...{ html_url: at(id), author_association: by, body },
            ...{ created_at: '2026-12-16T09:00:00Z', updated_at: '2026-12-16T09:00:00Z' },
          },
        });
        const PROXY = 'Access to this GitHub Actions path is not permitted through this proxy.';
        const refused = { status: 403, body: { message: PROXY } };
        const run = { databaseId: 1, headSha: sha, status: 'completed', conclusion: 'success' };
        const gh = cloud({
          ...{ '/releases': [], '/user': { login: 'octo' } },
          ...{ '/actions/variables': refused, '/actions/secrets': refused },
          '/issues': [
            issue(12, 'sold', 1),
            issue(13, 'stranger', 2),
            issue(14, 'missing', 3),
            // Still planned, so that Verify goes ahead.
            issue(15, 'ongoing', 1, { state: 'open', state_reason: null }),
            issue(16, 'unmerged', 1),
            issue(17, 'reply', 4),
            issue(18, 'planned', 1, { state_reason: 'not_planned' }),
          ],
          '/pulls': [12, 13, 14, 15, 17, 18].map((n) => pull(n)).concat(pull(16, false)),
          '/pulls/41': { base: { ref: 'main' }, labels: [{ name: 'factory:release' }] },
          '/commits': [{ commit: { committer: { date: '2026-12-15T10:00:00Z' } } }],
          ...comment(1),
          ...comment(2, 'CONTRIBUTOR'),
          ...comment(4, 'OWNER', 'Noted. <!-- factory:reply -->'),
          runs: [
            { has: 'ci.yml', stdout: [{ ...run, url: 'https://github.com/o/r/actions/runs/1' }] },
            { has: '--commit', stdout: [] },
          ],
        });
        const session = Object.entries(gh.env).filter(([name]) => name.startsWith('FACTORY_GH_'));
        const env = { ...Object.fromEntries(session), STAGING_URL: `http://127.0.0.1:${port}` };
        const { json, text } = await plan(env);
        assert.equal(json.next, 'verify', text);
        const expected = IDS.filter((id) => id !== 'sold');
        assert.deepEqual(
          json.args.controls,
          expected.map((id) => ({ control: `list.${id}`, screen: 'list', does: does(id) })),
        );
        assert.deepEqual(json.args.dropped, [
          { control: 'list.sold', does: does('sold'), issue: 12, comment: at(1) },
        ]);
        const said = json.args.warnings.join('\n');
        assert.match(said, /#13 .*list\.stranger, .*still expected: .*can't write to this repo/);
        assert.match(said, /#14 .*list\.missing, .*isn't there/);
        assert.match(said, /#16 .*list\.unmerged, .*no merged PR closed it/);
        assert.match(said, /#17 .*list\.reply, .*Claude's own/);
        assert.match(said, /#18 .*list\.planned, .*no merged PR closed it/);
        assert.doesNotMatch(said, /#1[25] /);
      });
    } finally {
      staging.close();
    }
  });

  it("builds an extension's commit once ci has passed, and says why it isn't ready", async () => {
    const use = async (/** @type {any} */ { dir, sha, plan }) => {
      const run = { databaseId: 1, headSha: sha, status: 'completed', url: 'https://x.test/1' };
      const at = async (/** @type {string} */ conclusion) => {
        const gh = cloud({
          ...{ '/releases': [], '/user': { login: 'octo' }, '/pulls': [], '/issues': [] },
          runs: [{ has: 'ci.yml', stdout: [{ ...run, conclusion }] }],
        });
        const session = Object.entries(gh.env).filter(([name]) => name.startsWith('FACTORY_GH_'));
        return plan(Object.fromEntries(session));
      };
      const red = await at('failure');
      assert.equal(red.json.checks.at(-1).id, 'develop-ci', red.text);
      const built = join(dir, 'product', '.factory', 'preview');
      assert.ok(!existsSync(built), 'nothing was built');
      // This product has no extension in it, so its build fails.
      const { code, json, text } = await at('success');
      assert.deepEqual([code, json.next, json.checks.at(-1).id], [1, 'blocked', 'preview'], text);
      assert.match(
        json.detail,
        new RegExp(`the extension built from ${sha.slice(0, 7)} isn't ready: `),
      );
      assert.doesNotMatch(text, /sentry|staging/i);
    };
    await withProduct('./gh-sentry-stub.mjs', use, 'extension');
  });

  it('reads the release, ci, staging and Sentry, then hands Verify its args', async () => {
    let sha = '';
    const staging = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', sha }));
    });
    await new Promise((resolve) => staging.listen(0, '127.0.0.1', () => resolve(undefined)));
    const address = staging.address();
    assert.ok(address && typeof address === 'object');
    const STAGING_URL = `http://127.0.0.1:${address.port}`;
    try {
      await withProduct('./gh-sentry-stub.mjs', async (product) => {
        sha = product.sha;
        const released = Date.now() + 60_000;
        const at = (/** @type {number} */ seconds) =>
          new Date(released + seconds * 1000).toISOString();
        const issue = (/** @type {number} */ loop, /** @type {string} */ createdAt) => ({
          body: findingIssue(finding(), loop, 0).body,
          createdAt,
        });
        const state = {
          variables: ['SENTRY_ORG', 'SENTRY_PROJECT'],
          secrets: ['SENTRY_READ_TOKEN'],
          releases: [{ tagName: 'v0.1.0', isDraft: false, publishedAt: at(0) }],
          issues: [issue(1, at(-30)), issue(2, at(-20))],
          ciSha: sha,
          runs: [],
        };
        const save = (/** @type {Record<string, any>} */ extra = {}) =>
          writeFileSync(join(product.dir, 'state.json'), JSON.stringify({ ...state, ...extra }));

        save();
        // From a subfolder: a session keeps the folder of its last cd.
        const ready = await product.plan({ STAGING_URL }, '.factory');
        assert.equal(ready.code, 0, ready.text);
        assert.equal(ready.json.next, 'verify', ready.text);
        assert.equal(ready.json.args.previousTag, 'v0.1.0');
        assert.equal(ready.json.args.loop, 0, 'the last release used both loops, not this one');
        assert.match(ready.json.args.warnings[0], /live test was skipped/);

        save({ variables: [] });
        const missing = await product.plan({ STAGING_URL });
        assert.equal(missing.code, 1, missing.text);
        assert.equal(missing.json.next, 'blocked');
        assert.equal(missing.json.args, null);
        assert.match(missing.json.detail, /SENTRY_ORG.*SENTRY_PROJECT/);

        save({ broken: 'secret list' });
        const unread = await product.plan({ STAGING_URL });
        assert.equal(unread.code, 4, unread.text);
        assert.equal(unread.json.args, undefined);
      });
    } finally {
      staging.close();
    }
  });
});

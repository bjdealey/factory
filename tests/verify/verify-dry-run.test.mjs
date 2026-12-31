// @ts-check
// T43: workflows/verify.js with stub agents.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { finding, mobileRuns, runVerify, STAGING, webRuns } from './harness.mjs';

const ALWAYS = ['e2e', 'browser-sweep', 'observability', 'security-performance', 'docs'];

describe('verify.js', () => {
  it('all green: runs the checks in parallel, then the release lead opens the version bump', async () => {
    const { result, calls, maxStartedBeforeFirstAnswer } = await runVerify();
    assert.equal(result.status, 'pass');
    assert.equal(result.releaseReady, true);
    assert.deepEqual(result.release, { version: '0.1.0', pr: 50, notes: [] });
    assert.deepEqual(
      calls.map((c) => c.check),
      [...ALWAYS, 'release'],
    );
    assert.equal(maxStartedBeforeFirstAnswer, ALWAYS.length, 'every check starts at once');
    assert.equal(result.agentCalls, 6);
    assert.deepEqual(
      result.checks.map((/** @type {any} */ c) => [c.check, c.ran, c.blocking]),
      ALWAYS.map((id) => [id, true, 0]),
    );
    assert.equal(result.evidence.length, ALWAYS.length);
    assert.equal(result.loop, 0);
  });

  it('gives each check its agent, model, skills and the staging deployment to test', async () => {
    const { calls } = await runVerify();
    /** @param {string} id */
    const call = (id) => {
      const found = calls.find((c) => c.check === id);
      assert.ok(found, id);
      return found;
    };
    assert.equal(call('e2e').opts.agentType, 'factory:tester');
    assert.equal(call('e2e').opts.model, 'sonnet');
    assert.match(call('e2e').prompt, /factory:webapp-testing/);
    assert.match(call('e2e').prompt, new RegExp(`E2E_BASE_URL=${STAGING} pnpm e2e`));
    assert.equal(call('observability').opts.model, 'haiku');
    assert.match(call('observability').prompt, /abc1234def/);
    assert.match(call('observability').prompt, /every feature in it reports its errors/);
    assert.match(call('observability').prompt, /errors are not reported \(fixBy build\)/);
    // verify-plan.mjs checks Sentry itself: an agent can't read it, so it blocked every run.
    assert.doesNotMatch(call('observability').prompt, /sentry|test event|fixBy you/i);
    assert.equal(call('docs').opts.model, 'haiku');
    assert.equal(call('security-performance').opts.agentType, 'factory:release-lead');
    assert.equal(call('security-performance').opts.model, 'opus');
    assert.match(call('security-performance').prompt, /the whole tree/);
    assert.match(call('browser-sweep').prompt, /Playwright/);
    for (const c of calls.filter((c) => c.check !== 'release')) {
      assert.deepEqual(c.opts.schema.required, ['blocking', 'warnings', 'evidence']);
      assert.match(c.prompt, /What blocks the release:/);
      assert.match(c.prompt, new RegExp(`Staging: ${STAGING}`));
    }
    assert.equal(call('release').opts.agentType, 'factory:release-lead');
    assert.equal(call('release').opts.schema.required.join(), 'version,pr,notes');
  });

  it('carries warnings found before the run, whatever its outcome', async () => {
    const before = 'sentry: the live test was skipped';
    const passed = await runVerify({ warnings: [before] });
    assert.equal(passed.result.status, 'pass');
    assert.deepEqual(passed.result.warnings, [before]);
    const failed = await runVerify({ warnings: [before] }, (call) =>
      call.check === 'e2e'
        ? { blocking: [finding()], warnings: ['slow test'], evidence: [] }
        : undefined,
    );
    assert.equal(failed.result.status, 'fail');
    assert.deepEqual(failed.result.warnings, [before, 'e2e: slow test']);
    const incomplete = await runVerify({ warnings: [before] }, (call) =>
      call.check === 'docs' ? null : undefined,
    );
    assert.equal(incomplete.result.status, 'incomplete');
    assert.deepEqual(incomplete.result.warnings, [before]);
    assert.deepEqual((await runVerify()).result.warnings, []);
  });

  it('reviews migrations only when some changed since the last tag', async () => {
    const { calls } = await runVerify({
      previousTag: 'v0.1.0',
      migrations: ['apps/api/migrations/0002_add_owner.sql'],
    });
    const migrations = calls.find((c) => c.check === 'migrations');
    assert.ok(migrations);
    assert.equal(migrations.opts.model, 'opus');
    assert.match(migrations.prompt, /0002_add_owner\.sql/);
    assert.match(migrations.prompt, /since v0\.1\.0/);
    assert.match(migrations.prompt, /deprecation-and-migration/);
    const sweep = calls.find((c) => c.check === 'security-performance');
    assert.match(sweep?.prompt ?? '', /git diff v0\.1\.0\.\.\.origin\/develop/);
  });

  it('uses the devtools skill for the sweep only when the repo configures its MCP', async () => {
    const { calls } = await runVerify({ devtools: true });
    const sweep = calls.find((c) => c.check === 'browser-sweep');
    assert.match(sweep?.prompt ?? '', /browser-testing-with-devtools/);
  });

  it('a blocking finding stops before the release, tagged with its check', async () => {
    const { result, calls } = await runVerify({ loop: 1 }, (call) =>
      call.check === 'e2e'
        ? { blocking: [finding()], warnings: ['slow test'], evidence: [] }
        : undefined,
    );
    assert.equal(result.status, 'fail');
    assert.equal(result.release, null);
    assert.ok(!calls.some((c) => c.check === 'release'));
    assert.equal(result.blocking.length, 1);
    assert.equal(result.blocking[0].check, 'e2e');
    assert.deepEqual(result.warnings, ['e2e: slow test']);
    assert.equal(result.loop, 1);
  });

  it('merges findings that share a cause into one, titled by the fix (CP7)', async () => {
    const seen = {
      e2e: finding({ title: 'Todos E2E fails: GET /api/todos returns HTML', area: 'web' }),
      observability: finding({ title: '/api/debug-sentry returns the page', area: 'api' }),
      'security-performance': finding({
        title: 'Page catch-all registered before /api routes',
        area: 'api',
        risk: 'high',
      }),
    };
    const fix = {
      title: "Register the /api routes before the page's catch-all",
      problem:
        'Every GET /api/* returns index.html: e2e, observability and security-performance saw it.',
      fix: 'Move the static routes below the /api routes, with a test that builds the app with a page.',
      risk: 'high',
      area: 'api',
      verify: 'pnpm test',
      files: ['apps/api/src/app.ts', 'apps/api/src/app.test.ts'],
    };
    const { result, calls } = await runVerify({ previousTag: 'v0.0.4' }, (call) => {
      if (call.check === 'group findings')
        return { groups: [{ members: [0, 1, 2], finding: fix }] };
      const found = seen[/** @type {keyof typeof seen} */ (call.check)];
      return found ? { blocking: [found], warnings: [], evidence: [] } : undefined;
    });
    const group = calls.find((c) => c.check === 'group findings');
    assert.ok(group);
    assert.equal(group.opts.model, 'sonnet');
    assert.deepEqual(group.opts.schema.required, ['groups']);
    assert.ok(
      !('fixBy' in group.opts.schema.properties.groups.items.properties.finding.properties),
    );
    assert.match(group.prompt, /0\. \[e2e\] Todos E2E fails/);
    assert.match(group.prompt, /2\. \[security-performance\] Page catch-all/);
    assert.match(group.prompt, /git diff v0\.0\.4\.\.\.origin\/develop/);
    assert.match(group.prompt, /\$STAGING_URL/);
    assert.equal(result.status, 'fail');
    assert.deepEqual(result.blocking, [
      { ...fix, check: 'e2e+observability+security-performance', fixBy: 'build' },
    ]);
    assert.equal(result.agentCalls, 6, 'five checks and one grouping call');
    assert.deepEqual(
      result.checks
        .filter((/** @type {any} */ c) => c.blocking)
        .map((/** @type {any} */ c) => c.check),
      ['e2e', 'observability', 'security-performance'],
      'each check still reports what it found',
    );
  });

  it('keeps findings with their own cause apart, and files them one by one if the grouping is bad', async () => {
    const three = (/** @type {any} */ answer) =>
      runVerify({}, (call) => {
        if (call.check === 'group findings') return answer;
        if (['e2e', 'docs', 'browser-sweep'].includes(call.check))
          return {
            blocking: [finding({ title: `${call.check} finding` })],
            warnings: [],
            evidence: [],
          };
        return undefined;
      });
    const merged = { ...finding({ title: 'One fix for two' }) };
    delete merged.fixBy;
    const partial = await three({
      groups: [{ members: [0, 2], finding: merged }, { members: [1] }],
    });
    assert.deepEqual(
      partial.result.blocking.map((/** @type {any} */ f) => [f.check, f.title]),
      [
        ['e2e+docs', 'One fix for two'],
        ['browser-sweep', 'browser-sweep finding'],
      ],
    );
    for (const bad of [
      { groups: [{ members: [0, 1], finding: merged }] },
      {
        groups: [
          { members: [0, 1], finding: merged },
          { members: [1, 2], finding: merged },
        ],
      },
      { groups: [{ members: [0, 1, 2] }] },
      { groups: [{ members: [0] }, { members: [1] }, { members: [2] }, { members: [3] }] },
      null,
    ]) {
      const { result, logs } = await three(bad);
      assert.equal(result.blocking.length, 3, JSON.stringify(bad));
      assert.ok(
        logs.some((l) => /filed on its own/.test(l)),
        JSON.stringify(bad),
      );
    }
  });

  it("doesn't group a single finding for Build, or ones only you can fix", async () => {
    const { result, calls } = await runVerify({}, (call) =>
      call.check === 'e2e'
        ? {
            blocking: [finding(), finding({ fixBy: 'you', title: 'Set up Sentry' })],
            warnings: [],
            evidence: [],
          }
        : undefined,
    );
    assert.ok(!calls.some((c) => c.check === 'group findings'));
    assert.equal(result.blocking.length, 2);
  });

  it('asks a check again once if its agent dies, and reports it missing if it dies twice', async () => {
    const once = await runVerify({}, (call) =>
      call.check === 'docs' && call.attempt === 1 ? null : undefined,
    );
    assert.equal(once.result.status, 'pass');
    assert.equal(once.calls.filter((c) => c.check === 'docs').length, 2);

    const twice = await runVerify({}, (call) => (call.check === 'docs' ? null : undefined));
    assert.equal(twice.result.status, 'incomplete');
    assert.deepEqual(twice.result.missing, ['docs']);
    assert.ok(!twice.calls.some((c) => c.check === 'release'));
  });

  it('reports a release lead that prepared nothing, and can skip release preparation', async () => {
    const red = await runVerify({}, (call) => (call.check === 'release' ? null : undefined));
    assert.equal(red.result.status, 'pass');
    assert.equal(red.result.releaseReady, false);

    const skipped = await runVerify({ prepareRelease: false });
    assert.equal(skipped.result.releaseReady, true);
    assert.ok(!skipped.calls.some((c) => c.check === 'release'));
  });

  it('does for a web product exactly what 0.11.3 did', async () => {
    const before = new URL('../fixtures/web-verify-0.11.3.json', import.meta.url);
    assert.deepEqual(
      JSON.parse(JSON.stringify(await webRuns())),
      JSON.parse(readFileSync(before, 'utf8')),
    );
  });

  it('refuses to start without the repo, plugin, staging URL and SHA', async () => {
    await assert.rejects(runVerify({ stagingUrl: '' }), /needs args/);
    await assert.rejects(runVerify({ sha: undefined }), /needs args/);
  });
});

describe('verify.js for a mobile product', () => {
  it('does exactly what 0.12.1 did', async () => {
    const before = new URL('../fixtures/mobile-verify-0.12.1.json', import.meta.url);
    assert.deepEqual(
      JSON.parse(JSON.stringify(await mobileRuns())),
      JSON.parse(readFileSync(before, 'utf8')),
    );
  });

  const flows = [
    { platform: 'ios', name: 'home', ok: true, screens: ['home'], errors: 0 },
    { platform: 'android', name: 'home', ok: false, screens: ['home', 'player'], errors: 2 },
  ];
  const preview = { url: 'https://github.com/o/r/actions/runs/7', flows };
  const app = { platform: 'mobile', preview, stagingUrl: undefined };
  const six = [
    'e2e',
    'screen-sweep',
    'observability',
    'migrations',
    'security-performance',
    'docs',
  ];

  it('runs its six checks from the preview, with no word of staging or a browser', async () => {
    const { result, calls } = await runVerify(
      { ...app, previousTag: 'v0.1.0', migrations: ['a.sql'] },
      (call) =>
        ['e2e', 'docs'].includes(call.check) && call.attempt === 1
          ? { blocking: [finding({ area: 'mobile' })], warnings: [], evidence: [] }
          : undefined,
    );
    assert.deepEqual(
      calls.map((c) => c.check),
      [...six, 'group findings'],
    );
    const clean = flows.map((f) => ({ ...f, ok: true, errors: 0 }));
    const passed = await runVerify({ ...app, preview: { ...preview, flows: clean } });
    assert.equal(passed.result.status, 'pass');
    assert.ok(passed.calls.some((c) => c.check === 'release'));
    for (const { check, prompt } of [...calls, ...passed.calls]) {
      assert.doesNotMatch(prompt, /staging|playwright|browser|webapp-testing|LCP/i, check);
      if (!['release', 'group findings'].includes(check))
        assert.match(prompt, /actions\/runs\/7/, check);
    }
    assert.deepEqual([result.platform, result.preview], ['mobile', preview]);
    assert.ok(!('stagingUrl' in result));
    assert.equal(result.blocking[0].area, 'mobile');
  });

  it('gives the two checks that rest on the run what it showed', async () => {
    const { calls } = await runVerify(app);
    const prompt = (/** @type {string} */ id) => calls.find((c) => c.check === id)?.prompt ?? '';
    for (const id of ['e2e', 'screen-sweep']) {
      assert.match(prompt(id), /^Failed: home on android\.$/m);
      assert.match(prompt(id), /^Logged an uncaught error: home on android\.$/m);
      assert.match(prompt(id), /^Screens opened on ios: home\.$/m);
      assert.match(prompt(id), /^Screens opened on android: none\.$/m);
      for (const flow of flows) assert.ok(prompt(id).includes(JSON.stringify(flow)));
    }
    assert.match(prompt('e2e'), /blocks the release: A flow that failed/);
    assert.match(
      prompt('screen-sweep'),
      /blocks the release: A key screen in the spec that no flow opened .*uncaught error/,
    );
  });

  it('blocks on a failed flow and on a logged error, whatever the agents say', async () => {
    const [good, bad] = flows;
    for (const [flow, check, title] of /** @type {[any, string, RegExp][]} */ ([
      [{ ...bad, errors: 0 }, 'e2e', /^Make the flow home pass on android$/],
      [{ ...bad, ok: true }, 'screen-sweep', /^Stop the uncaught errors in the flow home/],
    ])) {
      const args = { ...app, preview: { ...preview, flows: [good, flow] } };
      const { result } = await runVerify(args);
      assert.equal(result.status, 'fail');
      assert.equal(result.blocking.length, 1);
      assert.match(result.blocking[0].title, title);
      assert.deepEqual([result.blocking[0].check, result.blocking[0].area], [check, 'mobile']);
      const count = (/** @type {any} */ r) =>
        r.checks.find((/** @type {any} */ c) => c.check === check).blocking;
      assert.equal(count(result), 1);
      // Not twice, when the agent said it.
      const said = await runVerify(args, (call) =>
        call.check === check
          ? { blocking: [finding({ problem: 'The flow home fails' })], warnings: [], evidence: [] }
          : undefined,
      );
      assert.equal(count(said.result), 1);
    }
  });

  it('needs a preview with flows, and only a mobile product may leave out staging', async () => {
    for (const bad of [undefined, {}, { url: 'x' }, { url: 'x', flows: [] }, { flows }])
      await assert.rejects(runVerify({ ...app, preview: bad }), /needs args .*preview/);
    await assert.rejects(runVerify({ ...app, platform: undefined }), /stagingUrl/);
    await assert.rejects(runVerify({ ...app, platform: 'web' }), /stagingUrl/);
  });
});

describe('verify.js for an extension', () => {
  const preview = { path: '.factory/preview/abc', dist: 'C:/p/.factory/preview/abc/dist' };
  const args = { platform: 'extension', preview, stagingUrl: undefined };
  /** @param {{ calls: { check: string, prompt: string }[] }} run @param {string} id */
  const prompt = (run, id) => run.calls.find((c) => c.check === id)?.prompt ?? '';

  it('runs its checks from the preview folder, with no word of staging, Sentry or a phone', async () => {
    const passed = await runVerify(args);
    assert.equal(passed.result.status, 'pass');
    assert.deepEqual(
      passed.calls.map((c) => c.check),
      [...ALWAYS, 'release'],
    );
    const later = await runVerify({ ...args, previousTag: 'v0.1.0' }, (call) =>
      ['e2e', 'docs'].includes(call.check)
        ? { blocking: [finding({ area: 'extension' })], warnings: [], evidence: [] }
        : undefined,
    );
    assert.ok(later.calls.some((c) => c.check === 'group findings'));
    for (const { check, prompt: text } of [...passed.calls, ...later.calls]) {
      assert.doesNotMatch(text, /staging|sentry|phone|emulator|simulator|mobile|undefined/i, check);
      if (ALWAYS.includes(check)) assert.ok(text.includes(preview.path), check);
    }
    const { result } = later;
    assert.deepEqual([result.platform, result.preview], ['extension', preview]);
    assert.ok(!('stagingUrl' in result));
    assert.equal(result.blocking[0].area, 'extension');
  });

  it('runs every flow, and opens each key screen, with the built extension', async () => {
    const run = await runVerify(args);
    for (const id of ['e2e', 'browser-sweep'])
      assert.ok(prompt(run, id).includes(`EXTENSION_DIR="${preview.dist}"`), id);
    assert.match(prompt(run, 'e2e'), /every flow[\s\S]*blocks the release: Any failing flow/);
    assert.match(
      prompt(run, 'browser-sweep'),
      /each key screen listed in spec\/SPEC\.md[\s\S]*blocks the release: An error or a refused request .*no sample page/,
    );
    const devtools = await runVerify({ ...args, devtools: true });
    assert.equal(prompt(devtools, 'browser-sweep'), prompt(run, 'browser-sweep'));
  });

  it('blocks on a hidden failure, and after the first release on settings either version cannot read', async () => {
    const first = prompt(await runVerify(args), 'observability');
    assert.match(
      first,
      /blocks the release: A failure in this release that is hidden from the user \(/,
    );
    const next = prompt(await runVerify({ ...args, previousTag: 'v0.1.0' }), 'observability');
    assert.match(
      next,
      /hidden from the user; settings saved by v0\.1\.0 that this version can't read; or settings saved by this version that v0\.1\.0 can't work with/,
    );
  });

  it('needs a preview with its folder and what was built there', async () => {
    const { path, dist } = preview;
    for (const bad of [undefined, {}, { path }, { dist }, { path, dist: '' }, { path, dist: 1 }])
      await assert.rejects(runVerify({ ...args, preview: bad }), /needs args .*preview/);
    await assert.rejects(runVerify({ ...args, sha: '' }), /needs args .*preview/);
  });
});

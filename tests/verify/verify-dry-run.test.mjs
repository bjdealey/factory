// @ts-check
// T43: workflows/verify.js with stub agents.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { decide, findingIssue } from '../../plugins/factory/scripts/lib/fix-loop.mjs';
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

describe('verify.js for a product with drawn screens', () => {
  const files = (/** @type {string} */ name) => [
    `spec/design/${name}.html`,
    `spec/design/${name}.png`,
  ];
  const design = {
    folder: 'C:/p/.factory/design/copy/0a1b2c',
    screens: [
      {
        id: 'shortlist',
        states: [
          { state: 'first-use', files: files('shortlist.first-use') },
          { state: 'in-use', files: files('shortlist') },
          { state: 'failed', files: files('shortlist.failed') },
        ],
      },
      { id: 'panel', states: [{ state: 'in-use', files: files('panel') }] },
    ],
  };
  const flows = [{ platform: 'ios', name: 'home', ok: true, screens: ['home'], errors: 0 }];
  const url = 'https://github.com/o/r/actions/runs/7';
  const folder = { path: '.factory/preview/abc', dist: 'C:/p/.factory/preview/abc/dist' };
  /** Each platform's arguments, and the name of its sweep. @type {[Record<string, any>, string][]} */
  const PLATFORMS = [
    [{}, 'browser-sweep'],
    [{ platform: 'mobile', preview: { url, flows }, stagingUrl: undefined }, 'screen-sweep'],
    [{ platform: 'extension', preview: folder, stagingUrl: undefined }, 'browser-sweep'],
  ];
  const saw = (/** @type {string} */ screen, /** @type {string} */ state, note = '') => ({
    ...{ screen, state, compared: !note, note },
  });
  const all = [
    saw('shortlist', 'first-use'),
    saw('shortlist', 'in-use'),
    saw('shortlist', 'failed'),
    saw('panel', 'in-use'),
  ];
  /** A run in which the sweep returns these states. @param {any} states @param {Record<string, any>} [more] */
  const sweep = async (states, more = {}) => {
    const answer = { blocking: [], warnings: [], evidence: [], states, ...more };
    const { result } = await runVerify({ design }, (call) =>
      call.check === 'browser-sweep' ? answer : undefined,
    );
    return result;
  };
  /** @param {any} result @param {string} label */
  const told = (result, label) =>
    result.evidence
      .filter((/** @type {any} */ e) => e.label === label)
      .map((/** @type {any} */ e) => e.detail);

  it('has the sweep of each platform compare every drawn state, and changes no other check', async () => {
    for (const [args, id] of PLATFORMS) {
      const before = await runVerify(args);
      const { calls } = await runVerify({ ...args, design });
      assert.equal(calls.length, before.calls.length);
      for (const [i, call] of calls.entries()) {
        const { prompt, opts } = before.calls[i];
        if (call.check !== id) {
          assert.deepEqual([call.prompt, call.opts], [prompt, opts], call.check);
          continue;
        }
        assert.ok(!('states' in opts.schema.properties), 'nothing is asked of other products');
        assert.ok(call.opts.schema.required.includes('states'));
        assert.ok(call.prompt.includes(design.folder));
        for (const { id: screen, states } of design.screens)
          for (const { state, files: list } of states)
            assert.ok(call.prompt.includes(`\n- ${screen}, ${state}: ${list.join(', ')}\n`));
        // All that it did before is still there.
        for (const line of prompt.split('\n')) assert.ok(call.prompt.includes(line), line);
      }
    }
  });

  it('blocks on the four things that can be named, and on nothing else about the look', async () => {
    for (const [args, id] of PLATFORMS) {
      const { calls } = await runVerify({ ...args, design });
      const prompt = calls.find((c) => c.check === id)?.prompt ?? '';
      assert.match(
        prompt.split('What blocks the release: ')[1],
        /only these four block: an element or a state that is missing, elements in another order, text that is cut off or overlaps, and a screen without styles\. Everything else about the look is a warning\.$/,
      );
    }
  });

  it('names the states that were compared, and each that was not with why', async () => {
    const result = await sweep([
      ...all.slice(0, 2),
      saw('shortlist', 'failed', 'its request could not be blocked'),
      all[3],
    ]);
    assert.equal(result.status, 'pass');
    assert.deepEqual(told(result, 'Compared with its picture'), [
      'shortlist: first-use, in-use',
      'panel: in-use',
    ]);
    assert.deepEqual(told(result, 'Not compared with its picture'), [
      'shortlist, failed: its request could not be blocked',
    ]);
    assert.deepEqual(result.warnings, []);
  });

  it('never counts a state as compared that the check left out, or said two things of', async () => {
    const twice = [...all.slice(0, 3), saw('shortlist', 'in-use', 'no data'), saw('other', 'x')];
    const result = await sweep(twice);
    assert.deepEqual(told(result, 'Compared with its picture'), ['shortlist: first-use, failed']);
    assert.deepEqual(told(result, 'Not compared with its picture'), [
      'shortlist, in-use: no data',
      'panel, in-use: the check gave no reason',
    ]);
    for (const nothing of [undefined, [], all.map((s) => ({ ...s, compared: false }))]) {
      const none = await sweep(nothing);
      assert.deepEqual(told(none, 'Compared with its picture'), []);
      assert.equal(told(none, 'Not compared with its picture').length, 4);
      assert.match(none.warnings.join(), /browser-sweep: No drawn screen was compared/);
    }
  });

  it('keeps what the evidence allows, and never sends the design to Build to change', async () => {
    const long = all.map((s) => ({ ...s, compared: false, note: 'x'.repeat(400) }));
    const allowed = (await runVerify()).calls[0].opts.schema.properties.evidence.items.properties;
    for (const { label, detail } of (await sweep(long)).evidence) {
      assert.ok(label.length <= allowed.label.maxLength, label);
      assert.ok(detail.length <= allowed.detail.maxLength, detail);
    }
    const found = finding({ files: ['spec/design/shortlist.html', 'apps/web/src/List.tsx'] });
    const result = await sweep(all, { blocking: [found] });
    assert.equal(result.status, 'fail');
    assert.deepEqual(result.blocking[0].files, ['apps/web/src/List.tsx']);
  });

  it('counts a state only when nothing is said against it', async () => {
    const judged = { ...all[1], note: "couldn't reach it, judged from the code" };
    const result = await sweep([all[0], judged, ...all.slice(2)]);
    assert.deepEqual(told(result, 'Compared with its picture'), [
      'shortlist: first-use, failed',
      'panel: in-use',
    ]);
    assert.deepEqual(told(result, 'Not compared with its picture'), [
      `shortlist, in-use: ${judged.note}`,
    ]);
    const { calls } = await runVerify({ design });
    const sent = calls.find((c) => c.check === 'browser-sweep');
    assert.ok(sent);
    const { compared, note } = sent.opts.schema.properties.states.items.properties;
    for (const { description } of [compared, note]) assert.match(description, /empty/);
  });

  it('tells the release PR how many states were compared, and nothing without a design', async () => {
    assert.deepEqual((await sweep(all.slice(0, 3))).drawn, { states: 4, compared: 3 });
    assert.deepEqual((await sweep([])).drawn, { states: 4, compared: 0 });
    assert.ok(!('drawn' in (await runVerify()).result));
  });

  it('names no file of the design to fix, and no folder of this machine, also when findings merge', async () => {
    const page = 'spec/design/shortlist.html';
    const inFolder = `${design.folder}/${page}`;
    const files = [
      ...[page, `./${page}`, `.//spec/./design/x.png`, 'spec\\design\\shortlist.html', inFolder],
      ...[
        inFolder.replaceAll('/', '\\'),
        `/c/p/${page}`,
        `apps/../${page}`,
        'apps/web/src/List.tsx',
      ],
    ];
    const text = [
      `See ${inFolder}, ${inFolder.replaceAll('/', '\\')}`,
      `/c/p/.factory/design/copy/0a1b2c/${page} and .factory/design/copy/0a1b2c/${page}.`,
    ].join(' and ');
    const clean = `See ${[page, page, page, page].join(' and ')}.`.replace(' and ', ', ');
    const one = finding({ title: `As in ${inFolder}`, problem: text, fix: text, files });
    /** @param {any[]} found @param {any} [groups] */
    const filed = async (found, groups) => {
      const { result } = await runVerify({ design }, (call) =>
        call.check === 'browser-sweep'
          ? { blocking: found, warnings: [text], evidence: [], states: all }
          : call.check === 'group findings'
            ? groups
            : undefined,
      );
      assert.ok(!JSON.stringify(result).includes('0a1b2c'), 'the folder is nowhere in the result');
      return result;
    };
    const merged = Object.fromEntries(Object.entries(one).filter(([key]) => key !== 'fixBy'));
    for (const result of [
      await filed([one]),
      await filed([one, one], { groups: [{ members: [0, 1], finding: merged }] }),
    ]) {
      assert.equal(result.blocking.length, 1);
      const [{ title, problem, fix, files: left }] = result.blocking;
      assert.deepEqual(left, ['apps/web/src/List.tsx']);
      assert.deepEqual([title, problem, fix], [`As in ${page}`, clean, clean]);
    }
  });

  it('cuts no folder in half in the evidence, and knows one with a space as Git Bash writes it', async () => {
    const folder = 'C:/Users/A Person/p/.factory/design/copy/0a1b2c';
    const note = `${'x'.repeat(150)} /c${folder.slice(2)}/spec/design/shortlist.png`;
    const states = all.map((s) => ({ ...s, compared: false, note }));
    const { result } = await runVerify({ design: { ...design, folder } }, (call) =>
      call.check === 'browser-sweep'
        ? { blocking: [], warnings: [note], evidence: [], states }
        : undefined,
    );
    assert.doesNotMatch(JSON.stringify(result), /Users|Person|0a1b2c/);
  });

  it('leaves the findings of a product without a design as they are', async () => {
    const same = finding({
      problem: 'C:\\p\\spec\\design',
      files: ['spec/design/x.html', './a.ts'],
    });
    const { result } = await runVerify({}, (call) =>
      call.check === 'e2e' ? { blocking: [same], warnings: [], evidence: [] } : undefined,
    );
    assert.deepEqual(result.blocking, [{ check: 'e2e', ...same }]);
  });

  it('stops on a design that is not whole, and never takes it for none', async () => {
    const [screen] = design.screens;
    for (const bad of [
      null,
      {},
      'x',
      { ...design, folder: '' },
      { ...design, screens: [] },
      { ...design, screens: [{ id: 'shortlist', states: [] }] },
      { ...design, screens: [{ ...screen, states: [{ state: 'in-use', files: [] }] }] },
    ])
      await assert.rejects(runVerify({ design: bad }), /can't read the drawn screens/);
  });
});

describe('verify.js for the controls on drawn screens', () => {
  const files = ['spec/design/shortlist.html', 'spec/design/shortlist.png'];
  const design = {
    folder: 'C:/p/.factory/design/copy/0a1b2c',
    screens: [{ id: 'shortlist', states: [{ state: 'in-use', files }] }],
  };
  const states = [{ screen: 'shortlist', state: 'in-use', compared: true, note: '' }];
  const control = (/** @type {string} */ id, /** @type {string} */ does) => ({
    ...{ control: `shortlist.${id}`, screen: 'shortlist', does },
  });
  const controls = [
    control('open', 'opens the listing'),
    control('remove', 'takes it off the list'),
    control('buy', 'pays for the listing'),
  ];
  const clean = { blocking: [], warnings: [], evidence: [] };
  const worked = (/** @type {string} */ id, note = 'pressed it, and it did') => ({
    ...{ control: `shortlist.${id}`, result: 'worked', note },
  });
  const failed = (/** @type {string} */ id, note = 'nothing happened') => ({
    ...{ control: `shortlist.${id}`, result: 'failed', note },
  });
  const untried = (/** @type {string} */ id, /** @type {any} */ reason) => ({
    ...{ control: `shortlist.${id}`, result: 'not-tried', note: 'a real card' },
    ...(reason !== undefined && { reason }),
  });
  const all = [worked('open'), worked('remove'), worked('buy')];
  /**
   * A run in which the sweep says this of the controls, and then that when it's asked once more.
   * @param {any} first @param {any} [second] null for an agent that dies @param {Record<string, any>} [more]
   */
  const sweep = async (first, second = [], { args = {}, answer = {}, groups = undefined } = {}) => {
    const run = await runVerify({ design, controls, ...args }, ({ check }) => {
      if (/^(?:browser|screen)-sweep$/.test(check))
        return { ...clean, states, controls: first, ...answer };
      if (/ controls$/.test(check)) return second && { ...clean, controls: second };
      return check === 'group findings' ? groups : undefined;
    });
    return { ...run, again: run.calls.filter((c) => / controls$/.test(c.check)) };
  };

  it('asks the sweep for every control, and for what it has to do', async () => {
    const { result, calls, again } = await sweep(all);
    assert.equal(result.status, 'pass');
    assert.deepEqual(result.controls, { total: 3, worked: 3, notTried: [], dropped: [] });
    assert.equal(again.length, 0);
    const before = await runVerify({ design });
    for (const [i, { check, prompt, opts }] of calls.entries()) {
      if (check !== 'browser-sweep') {
        assert.deepEqual([prompt, opts], [before.calls[i].prompt, before.calls[i].opts], check);
        continue;
      }
      for (const { control, does } of controls)
        assert.ok(prompt.includes(`\n- ${control}: ${does}\n`), control);
      assert.match(prompt, /blocks as well\.$/);
      assert.ok(
        opts.schema.required.includes('controls') && opts.schema.required.includes('states'),
      );
    }
  });

  it('asks once more for those left out, for them alone, and counts what it then says', async () => {
    const { result, again } = await sweep(
      [worked('open')],
      [worked('remove'), untried('buy', 'payment')],
    );
    assert.equal(again.length, 1);
    const [{ prompt, opts }] = again;
    assert.ok(prompt.includes('\n- shortlist.remove: ') && prompt.includes('\n- shortlist.buy: '));
    assert.ok(!prompt.includes('shortlist.open'));
    assert.deepEqual(opts.schema.required, ['blocking', 'warnings', 'evidence', 'controls']);
    assert.equal(result.status, 'pass');
    assert.deepEqual(result.controls, {
      ...{ total: 3, worked: 2, dropped: [] },
      notTried: [
        {
          control: 'shortlist.buy',
          does: 'pays for the listing',
          reason: 'payment',
          note: 'a real card',
        },
      ],
    });
  });

  it('lets a failure in the second answer win, also for one that it was not asked about', async () => {
    const { result } = await sweep(
      [worked('open'), worked('remove')],
      [worked('buy'), failed('open')],
    );
    assert.equal(result.status, 'fail');
    assert.match(result.blocking[0].title, /shortlist\.open/);
    assert.equal(result.controls.worked, 2);
  });

  it('takes no note for an answer that says nothing, or that it was not tried', async () => {
    const rest = [worked('open'), worked('remove')];
    const bad = [
      '.',
      'ok',
      'n/a',
      'not tried',
      "it wasn't tried, it looks fine",
      'could not be tested here now',
    ];
    for (const note of bad)
      assert.equal((await sweep([...rest, worked('buy', note)])).again.length, 1, note);
    for (const note of [
      'pressed it, and the row was not shown any more',
      'typed 2 words, list shrank',
    ])
      assert.equal((await sweep([...rest, worked('buy', note)])).again.length, 0, note);
  });

  it('asks in batches of 20, each once more for what it left out, and counts the calls', async () => {
    const many = (/** @type {number} */ n) =>
      Array.from({ length: n }, (_, i) => control(`c${i}`, `does ${i}`));
    /** @param {number} n @param {string[]} [silent] left out of every first answer */
    const run = async (n, silent = []) => {
      const list = many(n);
      const { result, calls } = await runVerify(
        { design, controls: list },
        ({ check, attempt, prompt }) => {
          if (!check.startsWith('browser-sweep')) return undefined;
          const asked = list.filter((one) => prompt.includes(`\n- ${one.control}: `));
          assert.ok(asked.length <= 20);
          const answers = asked
            .filter((one) => attempt > 1 || !silent.includes(one.control))
            .map((one) => worked(one.control.slice('shortlist.'.length)));
          return { ...clean, states, controls: answers };
        },
      );
      assert.equal(result.agentCalls, calls.length);
      assert.deepEqual([result.status, result.controls.worked], ['pass', n]);
      return calls.length;
    };
    const none = (await runVerify({ design })).calls.length;
    assert.equal(await run(20), none);
    assert.equal(await run(21), none + 1);
    assert.equal(await run(150), none + 7);
    assert.equal(await run(41, ['shortlist.c25']), none + 3);
  });

  it('is unfinished when one is still missing, as a check that returned nothing is', async () => {
    const first = [worked('open'), worked('remove')];
    for (const second of [[], null, [worked('other')], [worked('buy', ' ')]]) {
      const { result, again } = await sweep(first, second);
      assert.equal(again.length, 1, 'it asks no third time');
      assert.equal(result.status, 'incomplete');
      assert.deepEqual(result.missing, ['browser-sweep']);
      assert.equal(result.release, null);
      assert.match(
        result.warnings.join(),
        /No answer that counts for these controls: shortlist\.buy$/,
      );
    }
    for (const nothing of [undefined, null, 'x', [null]])
      assert.equal((await sweep(nothing)).result.status, 'incomplete');
  });

  it('takes not-tried only for one of the four reasons', async () => {
    const rest = [worked('open'), worked('remove')];
    for (const reason of ['payment', 'account', 'device', 'third-party']) {
      const { result, again } = await sweep([...rest, untried('buy', reason)]);
      assert.deepEqual([result.status, again.length], ['pass', 0], reason);
      assert.equal(result.controls.worked, 2, 'it never counts as working');
      assert.equal(result.controls.notTried[0].reason, reason);
    }
    for (const reason of ['no time', "couldn't find it", '', undefined]) {
      const bad = [untried('buy', reason)];
      const { result, again } = await sweep([...rest, ...bad], bad);
      assert.deepEqual([result.status, again.length], ['incomplete', 1], String(reason));
      assert.deepEqual(result.controls.notTried, []);
    }
  });

  it('needs to hear what was seen, ignores what is not on the list, and takes the worse of two answers', async () => {
    const rest = [worked('open'), worked('remove')];
    assert.equal((await sweep([...rest, worked('buy', '')])).again.length, 1);
    assert.equal((await sweep([...rest, worked('buyer')])).again.length, 1);
    const other = await sweep([...all, failed('other')]);
    assert.equal(other.result.status, 'pass');
    const both = [worked('buy'), untried('buy', 'payment')];
    assert.equal((await sweep([...rest, ...both])).result.controls.notTried.length, 1);
    assert.equal((await sweep([...rest, worked('buy'), untried('buy', 'later')])).again.length, 1);
    for (const two of [
      [failed('buy'), worked('buy')],
      [untried('buy', 'x'), failed('buy', '')],
    ]) {
      const { result, again } = await sweep([...rest, ...two]);
      assert.deepEqual([result.status, again.length], ['fail', 0]);
    }
  });

  it('blocks on one that failed, and sends it to Build with its name, screen and promise', async () => {
    const { result } = await sweep([worked('open'), failed('remove'), worked('buy')]);
    assert.equal(result.status, 'fail');
    const [found] = result.blocking;
    assert.equal(result.blocking.length, 1);
    assert.equal(found.fixBy, 'build');
    assert.match(found.problem, /screen shortlist, shortlist\.remove doesn't .*: nothing happened/);
    const { next, file } = decide(result, 0);
    assert.equal(next, 'fix');
    const { body } = findingIssue(file[0], 1, 0);
    const loud = await sweep([
      failed('open', 'asked @team, <!-- x ![a](https://x.test/b)'),
      ...all.slice(1),
    ]);
    const issue = findingIssue(loud.result.blocking[0], 1, 0).body;
    assert.ok(issue.includes('asked @\u200bteam, &lt;!-- x !\u200b[a](https://x.test/b)'), issue);
    assert.match(body, /- shortlist\.remove, on the screen shortlist: takes it off the list\n/);
    // One that the second question finds out blocks as well.
    const later = await sweep(all.slice(0, 2), [failed('buy')]);
    assert.equal(later.result.status, 'fail');
    assert.match(later.result.blocking[0].title, /shortlist\.buy/);
  });

  it("keeps the sweep's own finding for it, and one finding for what has one cause", async () => {
    const said = [failed('open'), failed('remove'), worked('buy')];
    const names = (/** @type {any} */ f) => f.controls.map((/** @type {any} */ c) => c.control);
    const problem = 'On shortlist, shortlist.open and shortlist.remove do nothing.';
    const own = await sweep(said, [], { answer: { blocking: [finding({ problem })] } });
    assert.equal(own.result.blocking.length, 1);
    assert.deepEqual(names(own.result.blocking[0]), ['shortlist.open', 'shortlist.remove']);
    // Its name within another's isn't its name.
    const near = finding({ problem: 'shortlist.opening and my-shortlist.open' });
    const apart = await sweep([failed('open'), ...all.slice(1)], [], {
      answer: { blocking: [near] },
    });
    assert.equal(apart.result.blocking.length, 2);

    const { fixBy, ...one } = finding({ title: 'Load the script of the list' });
    void fixBy;
    const groups = { groups: [{ members: [0, 1], finding: one }] };
    const { result, calls } = await sweep(said, [], { groups });
    assert.equal(result.blocking.length, 1);
    assert.deepEqual(names(result.blocking[0]), ['shortlist.open', 'shortlist.remove']);
    const asked = calls.find((c) => c.check === 'group findings')?.prompt ?? '';
    assert.match(asked, /controls that failed: shortlist\.open \(opens the listing\)/);
  });

  it("takes an app's control as tried only when a flow of its preview run used it", async () => {
    const flow = { platform: 'ios', name: 'list', ok: true, screens: ['list'], errors: 0 };
    const flows = [
      flow,
      { ...flow, platform: 'android' },
      { ...flow, name: 'half' },
      { ...flow, name: 'half', platform: 'android', ok: false },
    ];
    const preview = { url: 'https://github.com/o/r/actions/runs/7', flows };
    const args = { platform: 'mobile', stagingUrl: undefined, preview };
    const say = (/** @type {string} */ note) =>
      controls.map(({ control: c }) => worked(c.slice(10), note));
    const good = await sweep(say('`list`: taps it, and it opens'), [], { args });
    assert.equal(good.again.length, 0);
    assert.equal(good.result.controls.worked, 3);
    for (const note of [
      'tapped it',
      'the list: opens',
      'gone: taps it',
      'half: taps it',
      'list',
      'list: no flow uses it',
      'list: ok',
    ]) {
      const { result, again } = await sweep(say(note), say(note), { args });
      assert.equal(again[0].check, 'screen-sweep controls');
      assert.ok(again[0].prompt.includes("The preview's result for each flow:"));
      assert.ok(result.missing.includes('screen-sweep'), note);
      assert.equal(result.controls.worked, 0, note);
    }
  });

  it('passes on what the owner dropped, and does not miss it on the screen', async () => {
    const comment = 'https://github.com/o/r/pull/41#issuecomment-9';
    const dropped = [{ control: 'shortlist.sold', does: 'shows the sold', issue: 12, comment }];
    for (const left of [controls, []]) {
      const { result, calls } = await sweep(left.length ? all : undefined, [], {
        args: { controls: left, dropped },
      });
      assert.equal(result.status, 'pass');
      assert.deepEqual(result.controls.dropped, dropped);
      const prompt = calls.find((c) => c.check === 'browser-sweep')?.prompt ?? '';
      assert.match(prompt, /dropped these controls since, .* no finding: shortlist\.sold\./);
    }
  });

  it('names no folder of this machine', async () => {
    const note = `see ${design.folder}/spec/design/shortlist.html`;
    const { result } = await sweep([
      failed('open', note),
      { ...untried('buy', 'device'), note },
      all[1],
    ]);
    assert.ok(!JSON.stringify(result).includes('0a1b2c'));
  });

  it('stops without the list, and never takes that for no controls', async () => {
    const [one] = controls;
    const broken = [undefined, null, 'x', [{ ...one, does: '' }], [{ control: 'a.b' }], [one, one]];
    for (const bad of broken)
      await assert.rejects(runVerify({ design, controls: bad }), /can't read the controls/);
    await assert.rejects(runVerify({ controls }), /can't read the controls/);
    await assert.rejects(
      runVerify({ design, controls, dropped: [{ control: 'a.b' }] }),
      /can't read the controls/,
    );
    assert.ok(!('controls' in (await runVerify()).result));
  });
});

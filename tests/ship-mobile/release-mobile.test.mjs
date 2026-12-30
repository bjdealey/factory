// @ts-check
// Cycle 3, R3: what a merged release does, by running release.yml's own steps with a stand-in for
// Expo's CLI and for GitHub (release-harness.mjs).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SHA, world } from './release-harness.mjs';

/** @typedef {Awaited<ReturnType<typeof world>>} World */

/** @param {Parameters<typeof world>[0]} options @param {(w: World) => Promise<void>} use */
async function using(options, use) {
  const w = await world(options);
  try {
    await use(w);
  } finally {
    w.close();
  }
}
/** The commands that change something at Expo. @param {World} w */
const sent = (w) =>
  w
    .expo()
    .calls.map((/** @type {any} */ c) => c.args)
    .filter((/** @type {string[]} */ [name]) => ['build', 'submit'].includes(name))
    .map((/** @type {string[]} */ args) => `${args[0]} ${args[args.indexOf('--platform') + 1]}`);

describe('release-mobile', () => {
  it('builds for both stores, submits both, then publishes the release', async () => {
    await using({}, async (w) => {
      const { ok, log } = await w.run();
      assert.ok(ok, log);
      assert.deepEqual(sent(w).slice(0, 2), ['build ios', 'build android']);
      assert.deepEqual(sent(w).slice(2).sort(), ['submit android', 'submit ios']);
      const { submissions } = w.expo();
      const track = submissions.find((/** @type {any} */ s) => s.androidConfig).androidConfig.track;
      assert.equal(track, 'INTERNAL');
      assert.equal(
        submissions.find((/** @type {any} */ s) => s.iosConfig).iosConfig.ascAppIdentifier,
        '6412345678',
      );
      const [release] = w.github.releases;
      assert.deepEqual([release.tag_name, release.target_commitish], ['v1.2.0', SHA]);
      assert.match(
        release.body,
        /^Sent to testers: TestFlight \(build 41\) and Google Play's internal track \(build 42\)\./,
      );
      assert.match(release.body, /check that your testers see it/);
      assert.match(release.body, /New player\./);
    });
  });

  for (const store of ['ios', 'android']) {
    it(`sends an app that is only for ${store} to that store alone`, async () => {
      const mobile = store === 'android' ? { ascApp: '' } : {};
      await using({ stores: [store], mobile }, async (w) => {
        const { ok, log } = await w.run();
        assert.ok(ok, log);
        assert.deepEqual(sent(w), [`build ${store}`, `submit ${store}`]);
        assert.equal(w.github.releases.length, 1);
      });
    });
  }

  it("goes to the internal track whatever the product's eas.json says", async () => {
    const eas = {
      build: { production: { distribution: 'internal', config: 'mine.yml' } },
      submit: {
        production: { android: { track: 'production' } },
        testers: { extends: 'production', android: { track: 'production', rollout: 1 } },
      },
    };
    await using({ eas }, async (w) => {
      const { ok, log } = await w.run();
      assert.ok(ok, log);
      assert.deepEqual(w.written().submit, {
        testers: {
          android: { track: 'internal', releaseStatus: 'completed' },
          ios: { ascAppId: '6412345678' },
        },
      });
      const { submissions, builds } = w.expo();
      assert.ok(!JSON.stringify(submissions).includes('PRODUCTION'));
      assert.deepEqual(builds[0].profile, {
        ...{ distribution: 'store', environment: 'production', autoIncrement: true },
        ...{ node: process.versions.node, pnpm: '12.29.0' },
      });
    });
  });

  it('sends nothing twice when it runs again after a release', async () => {
    await using({}, async (w) => {
      assert.ok((await w.run()).ok);
      const before = w.expo().calls.length;
      const again = await w.run();
      assert.ok(again.ok, again.log);
      assert.deepEqual(again.ran, ['Check the release is set up']);
      assert.equal(w.expo().calls.length, before);
      assert.equal(w.github.releases.length, 1);
    });
  });

  it('gives the token to the EAS CLI only, and never GitHub’s token with it', async () => {
    await using({}, async (w) => {
      const { ok, log } = await w.run();
      // The stand-in for expo throws when it's given a token.
      assert.ok(ok, log);
      assert.ok(!log.includes('expo-token'));
      for (const call of w.expo().calls)
        assert.deepEqual([call.token, call.github], ['expo-token', false]);
    });
  });

  it('builds nothing when something is missing, wrong or unreadable, and names each with its fix', async () => {
    /** @type {[string, Parameters<typeof world>[0], RegExp[]][]} */
    const cases = [
      ['no token', { token: false }, [/no EXPO_TOKEN secret\. Make a token/]],
      ['no project', { mobile: { expoProject: '' } }, [/no Expo project id\. Put the id/]],
      ['no iOS app id', { mobile: { ascApp: '' } }, [/no App Store Connect id\. Put the app's/]],
      ['no stores', { mobile: { stores: [] } }, [/doesn't say which stores/]],
      [
        'several at once',
        { token: false, mobile: { expoProject: '', ascApp: '' }, github: { environment: null } },
        [/EXPO_TOKEN/, /Expo project id/, /App Store Connect id/, /allows more than main/],
      ],
      [
        'any branch',
        { github: { environment: { deployment_branch_policy: null } } },
        [/allows more than main\. .*let only the branch main deploy/],
      ],
      [
        'protected branches',
        { github: { environment: { deployment_branch_policy: { protected_branches: true } } } },
        [/allows more than main/],
      ],
      [
        'one branch too many',
        { github: { policies: [{ name: 'main', type: 'branch' }, { name: 'develop' }] } },
        [/allows branch main, branch develop/],
      ],
      ['a tag', { github: { policies: [{ name: 'main', type: 'tag' }] } }, [/allows tag main/]],
      [
        'unreadable branches',
        { github: { status: { 'deployment-branch-policies': 403 } } },
        [/can't be read \(GitHub answered 403\)\. Run this again/],
      ],
      [
        'unreadable release',
        { github: { status: { 'git/ref': 500 } } },
        [/Whether v1\.2\.0 is released can't be read/],
      ],
      [
        "another app's identifier",
        { app: { ios: { bundleIdentifier: 'com.example.other' } } },
        [/ios\.bundleIdentifier in .* is com\.example\.other, not com\.example\.demo/],
      ],
      ['another project', { app: { extra: {} } }, [/extra\.eas\.projectId in .* is missing/]],
      ['another version', { app: { version: '1.0.0' } }, [/version in .* is 1\.0\.0, not 1\.2\.0/]],
      ['a refused token', { expo: { who: 'token-rejected' } }, [/doesn't accept EXPO_TOKEN/]],
      ['no answer', { expo: { who: 'indeterminate' } }, [/can't be asked who.*Run this again/]],
      ["someone else's project", { expo: { project: false } }, [/not authorized.*Check mobile/]],
    ];
    await Promise.all(
      cases.map(([name, options, expected]) =>
        using(options, async (w) => {
          const { ok, errors, log } = await w.run();
          assert.ok(!ok, name);
          assert.equal(errors.length, expected.length, `${name}: ${log}`);
          expected.forEach((pattern, i) => assert.match(errors[i], pattern, name));
          assert.deepEqual(sent(w), [], name);
          assert.equal(w.github.releases.length, 0, name);
        }),
      ),
    );
  });

  it('waits through a few failed reads, and finds a submission whose answer got lost', async () => {
    const failOnce = { 'build:view': 3, 'submit:list': 1 };
    await using({ stores: ['android'], expo: { failOnce } }, async (w) => {
      const { ok, log } = await w.run();
      assert.ok(ok, log);
    });
    await using({ stores: ['ios'], expo: { lose: true } }, async (w) => {
      const { ok, log } = await w.run();
      assert.ok(ok, log);
      assert.equal(w.expo().submissions.length, 1);
    });
  });

  it('publishes nothing unless every store has the upload', async () => {
    /** @type {[string, Record<string, unknown>, string[]][]} */
    const cases = [
      ['no build', { fail: { 'build ios': 'Error: no credentials' } }, ['build-failed', 'built']],
      ['a failed build', { build: { android: 'ERRORED' } }, ['built', 'build-failed']],
      ['a cancelled build', { build: { ios: 'CANCELED' } }, ['build-failed', 'built']],
      ['a refusal', { submit: { ios: { message: 'No.' } } }, ['submit-failed', 'submitted']],
      [
        'no submission',
        { fail: { 'submit android': 'Error: no' } },
        ['submitted', 'submit-failed'],
      ],
    ];
    for (const [name, expo, states] of cases) {
      await using({ expo }, async (w) => {
        const { ok, log } = await w.run();
        assert.ok(!ok, name);
        assert.deepEqual(
          w.results().map((/** @type {any} */ r) => r.state),
          states,
          `${name}: ${log}`,
        );
        // Nothing is submitted while a build is missing.
        if (states.includes('build-failed')) assert.equal(w.expo().submissions.length, 0, name);
        assert.equal(w.github.releases.length, 0, name);
      });
    }
  });

  it('gives up when the time is over, and says that it does not know', async () => {
    await using({ expo: { slow: true } }, async (w) => {
      const { ok, errors } = await w.run({ WAIT_MINUTES: '0' });
      assert.ok(!ok);
      assert.match(errors[0], /ios: build-unknown: the wait for the build ended first/);
      assert.deepEqual(w.expo().submissions, []);
    });
  });

  it('says how to publish by hand when only the GitHub Release fails', async () => {
    await using({ github: { status: { releases: 500 } } }, async (w) => {
      const { ok, errors } = await w.run();
      assert.ok(!ok);
      assert.match(
        errors[0],
        /Testers have v1\.2\.0, but .*gh release create v1\.2\.0 --target a+/,
      );
    });
  });
});

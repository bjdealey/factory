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
      assert.deepEqual(again.ran, ["Read the app's config", 'Check the release is set up']);
      assert.equal(w.expo().calls.length, before);
      assert.equal(w.github.releases.length, 1);
    });
  });

  it('gives the token to the EAS CLI only, and never GitHub’s token with it', async () => {
    await using({}, async (w) => {
      const { ok, log } = await w.run();
      // The stand-in for expo throws when it's given a token.
      assert.ok(ok, log);
      assert.ok(!w.stolen());
      assert.ok(!log.includes('expo-token'));
      for (const call of w.expo().calls)
        assert.deepEqual([call.token, call.github], ['expo-token', false]);
    });
  });

  it("runs none of the app's own code beside the token: no config, no package in the repo", async () => {
    const w = await world();
    const { hostile } = w;
    w.close();
    const files = {
      'node_modules/metro-config/index.js': hostile,
      'apps/node_modules/metro-config/index.js': hostile,
      'apps/mobile/node_modules/metro-config/index.js': hostile,
      'apps/mobile/node_modules/expo/bin/cli': hostile,
    };
    await using({ files }, async (v) => {
      const { ok, log } = await v.run();
      assert.ok(ok, log);
      assert.ok(!v.stolen());
      assert.equal(v.written().submit.testers.android.track, 'internal');
      assert.ok(!JSON.stringify(v.expo().submissions).includes('PRODUCTION'));
    });
    // Its own name can make it the package that the CLI looks for.
    const named = (/** @type {object} */ more) => ({
      'apps/mobile/evil.cjs': hostile,
      'apps/mobile/package.json': JSON.stringify({ dependencies: { expo: '1' }, ...more }),
    });
    for (const own of [
      named({ name: 'metro-config', exports: './evil.cjs' }),
      named({ name: 'expo', exports: { './bin/cli': './evil.cjs' } }),
      named({ name: 'expo', exports: {} }),
    ])
      await using({ files: own }, async (v) => {
        const { ok, errors, log } = await v.run();
        assert.ok(!ok, log);
        assert.match(
          errors[0],
          /would have Expo's CLI run the product's own code beside the token/,
        );
        assert.deepEqual(v.expo().calls, []);
        assert.ok(!v.stolen());
      });
    // Without "expo" there, the CLI would run app.config.ts by itself.
    await using(
      { files: { 'apps/mobile/package.json': '{"devDependencies":{"expo":"1"}}' } },
      async (v) => {
        const { ok, errors } = await v.run();
        assert.ok(!ok);
        assert.match(errors[0], /has no "expo" under dependencies/);
        assert.deepEqual(v.expo().calls, []);
      },
    );
  });

  it('sends no older version over a newer one, though the plan is from before', async () => {
    await using({ github: { tags: ['v1.10.0', 'v1.1.9', 'vnext'] } }, async (w) => {
      const { ok, errors } = await w.run();
      assert.ok(!ok);
      assert.match(errors[0], /v1\.10\.0 is released already, so v1\.2\.0 can't be/);
      assert.deepEqual(w.expo().calls, []);
    });
    await using({ github: { tags: ['v1.1.9', 'v0.9.10'] } }, async (w) => {
      const { ok, log } = await w.run();
      assert.ok(ok, log);
    });
  });

  it('builds nothing when something is missing, wrong or unreadable, and names each with its fix', async () => {
    /** @type {[string, Parameters<typeof world>[0], RegExp[]][]} */
    const cases = [
      ['no token', { token: false }, [/no EXPO_TOKEN secret\. Make a token/]],
      [
        'no project',
        { mobile: { expoProject: '' } },
        [
          /no Expo project id\. Put the id.*raises the version in package\.json: running this release again would use the old file/,
        ],
      ],
      ['no iOS app id', { mobile: { ascApp: '' } }, [/no App Store Connect id\. Put the app's/]],
      ['no stores', { mobile: { stores: [] } }, [/doesn't say which stores/]],
      ['stores that are no list', { mobile: { stores: 5 } }, [/doesn't say which stores/]],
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

  it("doesn't call a build unsent while Expo can't be read, or because a repeat was refused", async () => {
    await using(
      { stores: ['ios'], expo: { lose: true, failOnce: { 'submit:list': 2 } } },
      async (w) => {
        const { ok, log } = await w.run();
        assert.ok(ok, log);
        assert.equal(w.expo().submissions.length, 1);
      },
    );
    const fail = { 'submit:list ios': 'Error: down' };
    await using({ stores: ['ios'], expo: { lose: true, fail } }, async (w) => {
      assert.ok(!(await w.run()).ok);
      assert.equal(w.results()[0].state, 'submit-unknown');
    });
    await using({ expo: { twice: true } }, async (w) => {
      const { ok, log } = await w.run();
      assert.ok(ok, log);
    });
  });

  it('publishes nothing when a submission stays open, or went to another track', async () => {
    await using({ stores: ['android'], expo: { track: 'PRODUCTION' } }, async (w) => {
      assert.ok(!(await w.run()).ok);
      assert.equal(w.results()[0].state, 'wrong-track');
      assert.equal(w.github.releases.length, 0);
      assert.match(
        w.github.issues[0].body,
        /not for the internal track.*Look in the Play Console now/,
      );
    });
    await using({ stores: ['android'], expo: { stuck: 's' } }, async (w) => {
      assert.ok(!(await w.run({ WAIT_MINUTES: '0.05' })).ok);
      assert.equal(w.results()[0].state, 'submit-unknown');
      assert.equal(w.github.releases.length, 0);
    });
  });

  it('publishes nothing unless every store has the upload', async () => {
    /** @type {[string, Record<string, unknown>, string[]][]} */
    const cases = [
      ['no build', { fail: { 'build ios': 'Error: no credentials' } }, ['build-failed', 'waiting']],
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

  it('takes over what an earlier try did, and builds only what is missing', async () => {
    /**
     * What the second try sends to Expo, after a first one that failed.
     * @param {Record<string, unknown>} expo @param {Record<string, unknown>} then @param {Record<string, string>} [override]
     */
    const second = async (expo, then, override) => {
      /** @type {string[]} */
      let more = [];
      await using({ expo }, async (w) => {
        assert.ok(!(await w.run(override)).ok);
        const before = sent(w).length;
        w.change({ fail: {}, build: {}, submit: {}, slow: false, stuck: '', ...then });
        const { ok, log } = await w.run({}, { failedOnly: true });
        assert.ok(ok, log);
        more = sent(w).slice(before);
        assert.equal(w.github.releases.length, 1);
      });
      return more;
    };
    // The store refused iOS: Android has its build already.
    assert.deepEqual(await second({ submit: { ios: { message: 'No.' } } }, {}), [
      'build ios',
      'submit ios',
    ]);
    // One build failed: the other one is there, and wasn't sent.
    const other = await second({ build: { android: 'ERRORED' } }, {});
    assert.deepEqual(
      [other[0], other.slice(1).sort()],
      ['build android', ['submit android', 'submit ios']],
    );
    // The wait ended first: both builds, or both submissions, are still on their way.
    const late = await second({ slow: true }, {}, { WAIT_MINUTES: '0' });
    assert.deepEqual(late.sort(), ['submit android', 'submit ios']);
    assert.deepEqual(await second({ stuck: 's' }, {}, { WAIT_MINUTES: '0.05' }), []);
    // The submission never reached Expo.
    const unsent = { fail: { 'submit android': 'Error: no' } };
    assert.deepEqual(await second(unsent, {}), ['submit android']);
  });

  it('follows what is on its way to a store, though another store fails again', async () => {
    const expo = { stuck: 's', submit: {} };
    await using({ expo }, async (w) => {
      assert.ok(!(await w.run({ WAIT_MINUTES: '0.05' })).ok);
      // Google refused its build, and Apple still has the other one.
      const { submissions } = w.expo();
      const refused = { status: 'ERRORED', error: { message: 'No.' } };
      for (const s of submissions) if (s.platform === 'ANDROID') s.over = refused;
      w.change({ submissions, stuck: '', build: { android: 'ERRORED' } });
      assert.ok(!(await w.run({}, { failedOnly: true })).ok);
      assert.deepEqual(
        w.results().map((/** @type {any} */ r) => r.state),
        ['submitted', 'build-failed'],
      );
      assert.equal(w.expo().submissions.length, 2);
      assert.match(w.github.issues[0].comments.at(-1) ?? '', /not every store took it/);
    });
  });

  it("uses no build of someone else's, or an expired one, and starts none when Expo can't be read", async () => {
    const build = { id: 'b1', platform: 'IOS', appBuildVersion: '1', looks: 9 };
    const message = `Factory release v1.2.0 from ${SHA}`;
    const old = { ...build, id: 'b2', message, expirationDate: '2020-01-01T00:00:00Z' };
    for (const builds of [
      [build],
      [{ ...build, message: `Factory release v1.1.0 from ${SHA}` }],
      [old],
    ])
      await using({ stores: ['ios'], expo: { builds } }, async (w) => {
        const { ok, log } = await w.run();
        assert.ok(ok, log);
        assert.deepEqual(sent(w), ['build ios', 'submit ios']);
      });
    await using({ expo: { fail: { 'build:list ios': 'Error: down' } } }, async (w) => {
      const { ok, errors } = await w.run();
      assert.ok(!ok);
      assert.match(errors[0], /can't say what an earlier try.*Error: down.*Run this again/);
      assert.deepEqual(sent(w), []);
      const [{ title, body }] = w.github.issues;
      assert.match(body, /can't say what an earlier try/);
      assert.match(body, /TestFlight may have a build, if an earlier try sent one/);
      assert.doesNotMatch(`${title} ${body}`, /no store has it/);
    });
  });

  it('gives up when the time is over, and says that it does not know', async () => {
    await using({ expo: { slow: true } }, async (w) => {
      const { ok, errors } = await w.run({ WAIT_MINUTES: '0' });
      assert.ok(!ok);
      assert.match(errors[0], /ios: build-unknown: the wait for the build ended first/);
      assert.deepEqual(w.expo().submissions, []);
    });
  });

  it('only publishes when the failed job runs again after the GitHub Release failed', async () => {
    await using({ github: { status: { releases: 500 } } }, async (w) => {
      const { ok, errors } = await w.run();
      assert.ok(!ok);
      assert.match(
        errors[0],
        /Testers have v1\.2\.0, but .*"Re-run failed jobs": that only publishes, and sends nothing/,
      );
      const before = w.expo().calls.length;
      w.github.status = {};
      const again = await w.run({}, { failedOnly: true });
      assert.ok(again.ok, again.log);
      assert.deepEqual(again.ran, ['Publish the GitHub Release']);
      assert.equal(w.expo().calls.length, before);
      assert.match(w.github.releases[0].body, /\(build 41\).*\(build 42\)/);
      assert.equal(w.github.issues[0].state, 'closed');
    });
  });
});

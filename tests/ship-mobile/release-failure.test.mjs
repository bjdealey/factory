// @ts-check
// Cycle 3, R3: a mobile release that fails, by running release.yml's own steps (release-harness.mjs):
// nothing is published, and one issue says what each store has and what to do.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RUN_URL, SHA, world } from './release-harness.mjs';

/**
 * Runs a release that fails, and returns its one issue.
 * @param {Parameters<typeof world>[0]} options
 * @param {Record<string, string>} [override]
 * @param {(w: Awaited<ReturnType<typeof world>>) => Promise<void>} [then]
 */
async function failing(options, override, then) {
  const w = await world(options);
  try {
    const { ok, log } = await w.run(override);
    assert.ok(!ok, log);
    assert.equal(w.github.issues.length, 1, log);
    const [issue] = w.github.issues;
    const { title, body, labels } = issue;
    assert.deepEqual(labels, ['bug']);
    assert.ok(body.startsWith('<!-- factory:release-rollback v1.2.0 -->\n'));
    assert.ok(body.includes(`\nRelease: v1.2.0 (${SHA.slice(0, 7)}). Run: ${RUN_URL}\n`));
    // Never a claim that something was undone.
    assert.doesNotMatch(body.split('\n').slice(1).join('\n'), /roll(ed)?.?back/i);
    if (then) await then(w);
    return { title, body, releases: w.github.releases };
  } finally {
    w.close();
  }
}
const IOS = 'https://expo.dev/accounts/octo/projects/demo/builds/b41';
const ANDROID = 'https://expo.dev/accounts/octo/projects/demo/builds/b42';
const NO = { message: 'It was refused.' };

describe('a mobile release that fails', () => {
  it('says which store has the build and which does not, for each store alone and for both', async () => {
    const one = await failing({ expo: { submit: { ios: NO } } });
    assert.equal(one.title, "Release v1.2.0 didn't reach every store");
    assert.ok(one.body.includes(`- ❌ TestFlight didn't get [build](${IOS}) 41: [submission](`));
    assert.ok(one.body.includes('failed: `It was refused.`'));
    assert.ok(
      one.body.includes(
        `- ✅ Google Play's internal track took [build](${ANDROID}) 42. Testers may`,
      ),
    );

    const other = await failing({ expo: { submit: { android: NO } } });
    assert.ok(other.body.includes(`- ✅ TestFlight took [build](${IOS}) 41.`));
    assert.ok(
      other.body.includes(`- ❌ Google Play's internal track didn't get [build](${ANDROID})`),
    );

    const both = await failing({ expo: { submit: { ios: NO, android: NO } } });
    assert.equal(both.body.match(/- ❌/g)?.length, 2);
    for (const { releases } of [one, other, both]) assert.deepEqual(releases, []);
  });

  it('says that no store has it when a build failed, and links the builds', async () => {
    const { title, body, releases } = await failing({ expo: { build: { ios: 'ERRORED' } } });
    assert.equal(title, "Release v1.2.0 wasn't sent to testers");
    assert.match(body, /no store has it/);
    assert.ok(body.includes(`TestFlight didn't get a build: [build](${IOS}) failed`));
    assert.ok(body.includes("It was built, but not sent, because another store's build failed."));
    assert.doesNotMatch(body, /If testers have a bad build/);
    assert.deepEqual(releases, []);
    const never = await failing({ expo: { fail: { 'build android': 'Build quota exceeded.' } } });
    assert.match(never.body, /the build failed: `Build quota exceeded\.`/);
  });

  it('says how to stop a bad build once a store has one, and that nothing was undone', async () => {
    const { body } = await failing({ expo: { submit: { ios: NO } } });
    assert.match(body, /A store can't take a build back, so nothing was undone/);
    assert.match(body, /TestFlight, then the build, and choose Expire Build/);
    assert.match(body, /Internal testing, and choose Pause track/);
  });

  it("says what to upload and where when Google wants an app's first release by hand", async () => {
    for (const message of [
      'You have to upload your first build manually.',
      'Package not found: com.example.demo.',
      'Google Api Error: applicationNotFound',
    ]) {
      const { body } = await failing({ expo: { submit: { android: { message } } } });
      assert.match(
        body,
        /1\. Google takes an app's first release only by hand\. Download the \.aab/,
      );
      assert.ok(body.includes(`file of [build](${ANDROID}) at Expo`));
      assert.match(body, /Play Console, under Testing, Internal testing, Create new release/);
    }
    const message = 'Only releases with status draft may be created on draft app.';
    const draft = await failing({ expo: { submit: { android: { message } } } });
    assert.match(draft.body, /1\. Google takes only draft releases until the app itself is set up/);
    const other = await failing({ expo: { submit: { ios: { message: 'first build' } } } });
    assert.doesNotMatch(other.body, /Google takes/);
  });

  it('names what is missing when it stopped before any build', async () => {
    const { title, body } = await failing({ token: false });
    assert.equal(title, "Release v1.2.0 wasn't sent to testers");
    assert.match(body, /- ❌ `The production environment has no EXPO_TOKEN secret\./);
    const refused = await failing({ expo: { who: 'token-rejected' } });
    assert.match(refused.body, /- ❌ `Expo doesn't accept EXPO_TOKEN\./);
    const broken = await failing({ app: /** @type {any} */ ({ toJSON: () => undefined }) });
    assert.match(broken.body, /- ❌ `The app's config can't be read/);
    const wrong = await failing({ app: { version: '1.0.0' } });
    assert.match(wrong.body, /- ❌ `version in apps\/mobile\/app\.config\.ts is 1\.0\.0/);
  });

  it('says that nobody knows, when the machine that was sending it is gone', async () => {
    const w = await world();
    try {
      assert.ok(!(await w.run({}, { lost: true })).ok);
      const [{ title, body }] = w.github.issues;
      assert.equal(title, 'Nobody knows whether release v1.2.0 reached testers');
      assert.match(body, /Any store may have it/);
      assert.match(body, /## If testers have a bad build/);
      assert.doesNotMatch(body, /no store has it|before any build/);
    } finally {
      w.close();
    }
  });

  it('says that it does not know, when the wait ended first', async () => {
    const { body } = await failing({ expo: { slow: true } }, { WAIT_MINUTES: '0' });
    assert.match(
      body,
      /the wait for the build ended first`\. Running this again sends it once it's done/,
    );
  });

  it('can run again after any partial failure, with a higher number for what failed, and closes its issue', async () => {
    /** @type {[Record<string, unknown>, number, number][]} */
    const cases = [
      [{ submit: { ios: NO } }, 44, 42],
      [{ build: { android: 'ERRORED' } }, 41, 44],
    ];
    for (const [expo, ios, android] of cases) {
      await failing({ expo }, {}, async (w) => {
        // Again, and it fails again: still one issue.
        assert.ok(!(await w.run({}, { failedOnly: true })).ok);
        assert.equal(w.github.issues.length, 1);
        assert.match(
          w.github.issues[0].comments[0],
          /^It was tried again: v1\.2\.0 isn't released/,
        );
        w.change({ submit: {}, build: {} });
        const { ok, log } = await w.run({}, { failedOnly: true });
        assert.ok(ok, log);
        const numbers = w.expo().builds.map((/** @type {any} */ b) => Number(b.appBuildVersion));
        assert.deepEqual(numbers, [41, 42, 43, 44]);
        assert.match(
          w.github.releases[0].body,
          new RegExp(`\\(build ${ios}\\).*\\(build ${android}\\)`),
        );
        assert.equal(w.github.releases.length, 1);
        assert.equal(w.github.issues[0].state, 'closed');
        assert.match(
          w.github.issues[0].comments.at(-1),
          /reached testers when the release ran again/,
        );
      });
    }
  });

  it("leaves other people's issues alone, and lets no text from outside mention anyone", async () => {
    const body = '<!-- factory:release-rollback v1.2.0 -->\nMine.';
    const theirs = { number: 1, state: 'open', user: { login: 'someone' }, body, comments: [] };
    const w = await world({
      github: { issues: [theirs] },
      expo: { submit: { ios: { message: '`@octo\n<!-- factory:release-rollback v9.9.9 -->' } } },
    });
    try {
      assert.ok(!(await w.run()).ok);
      assert.equal(w.github.issues.length, 2);
      assert.equal(w.github.issues[0].body, body);
      const text = w.github.issues[1].body;
      assert.ok(text.includes('failed: `@octo <!-- factory:release-rollback v9.9.9 -->`'));
    } finally {
      w.close();
    }
  });

  it('asks only for the GitHub Release when every store has the build', async () => {
    const { title, body } = await failing({ github: { status: { releases: 500 } } });
    assert.match(title, /reached testers, but isn't published on GitHub/);
    assert.match(body, /choose "Re-run failed jobs": that only publishes, and sends nothing/);
    assert.doesNotMatch(body, /What to do/);
  });
});

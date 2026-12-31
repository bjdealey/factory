// @ts-check
// Cycle 4, R4: a release that fails at any step publishes nothing and says which step in one issue, and running it
// again finishes it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import { outcomeOf } from '../../plugins/factory/scripts/release-watch.mjs';
import { PAGE, steps, world } from './release-harness.mjs';

/** @typedef {Awaited<ReturnType<typeof world>>} World */
const BOT = { login: 'github-actions[bot]' };

/**
 * One way to fail each step.
 * @type {Record<string, { fail?: string, status?: Record<string, number>, spoil?: string, step: string, says: RegExp, problem?: RegExp }>}
 */
const FAILURES = {
  'what is released cannot be read': {
    status: { 'GET releases?': 502 },
    step: 'look',
    says: /looking at what is released already/,
    problem: /GitHub answered 502/,
  },
  'the install': { fail: 'install', step: 'install', says: /installing the packages/ },
  'the build': { fail: 'build', step: 'build', says: /the build/ },
  'the package check': { fail: 'check', step: 'check', says: /the package check/ },
  'a @smoke flow': { fail: 'smoke', step: 'smoke', says: /a main flow \(@smoke\)/ },
  'a flow that changes the zip': {
    fail: 'zip-changed',
    step: 'upload',
    says: /the upload/,
    problem: /the zip changed after it was made/,
  },
  'making the draft': {
    status: { 'POST releases?': 500, 'POST releases': 500 },
    step: 'upload',
    says: /the upload/,
  },
  'the upload of the checksum': {
    status: { '.sha256': 500 },
    step: 'upload',
    says: /the upload to GitHub/,
    problem: /GitHub answered 500/,
  },
  'a zip that GitHub kept wrongly': {
    spoil: '.zip',
    step: 'compare',
    says: /comparing the uploaded files/,
    problem: /isn't the one that was tried/,
  },
  'a checksum that GitHub kept wrongly': { spoil: '.sha256', step: 'compare', says: /comparing/ },
  'the publishing': {
    status: { 'PATCH releases/': 500 },
    step: 'publish',
    says: /publishing the release/,
    problem: /GitHub answered 500 for publishing it/,
  },
};

describe("an extension's release that fails", () => {
  /** @type {World[]} */
  const open = [];
  afterEach(() => open.splice(0).forEach((w) => w.close()));
  /** @param {Parameters<typeof world>[0]} [options] */
  const start = async (options) => {
    const w = await world(options);
    open.push(w);
    return w;
  };
  /** One published release, with the zip and its own checksum. @param {World} w */
  const isPublished = (w) => {
    const [release, ...more] = w.mine();
    assert.deepEqual([more.length, release.draft, w.state.tags['v1.1.0']], [0, false, w.sha()]);
    const [zip, sum] = ['.zip', '.sha256'].map((end) =>
      release.assets.find((a) => a.name.endsWith(end)),
    );
    const sha256 = createHash('sha256')
      .update(zip?.data ?? '')
      .digest('hex');
    assert.equal(sum?.data.toString(), `${sha256}  demo-v1.1.0.zip\n`);
    assert.equal(release.assets.length, 2);
  };

  for (const [name, { fail, status, spoil, step, says, problem }] of Object.entries(FAILURES))
    it(`publishes nothing for ${name}, opens one issue, and finishes when run again`, async () => {
      const w = await start();
      Object.assign(w.state, { fail: status ?? {}, spoil: spoil ?? '' });
      const out = await w.run({ fail });
      assert.deepEqual(out.failed, ['release-extension'], out.log);
      assert.deepEqual(out.ran.slice(-2), [step, 'report'], out.log);
      assert.equal(w.state.tags['v1.1.0'], undefined);
      assert.ok(w.mine().every((r) => r.draft));

      assert.equal(w.state.issues.length, 1);
      const [{ title, body, labels }] = w.state.issues;
      assert.deepEqual(labels, ['bug']);
      assert.ok(body.startsWith('<!-- factory:release-rollback v1.1.0 -->\n'));
      for (const text of [title, body]) assert.match(text, says);
      assert.match(body, /isn't published/);
      assert.match(body, /Nobody's installed version is affected/);
      assert.ok(body.includes(`[v1.0.0](${PAGE}/releases/tag/v1.0.0)`));
      if (problem) assert.match(body, problem);
      const said = `${title}\n${body.slice(body.indexOf('\n'))}`;
      assert.doesNotMatch(said, /roll(ed|ing)?[ -]?back|production|staging|tester|store/i);

      Object.assign(w.state, { fail: {}, spoil: '' });
      const again = await w.run({ failedOnly: true });
      assert.ok(again.ok, again.log);
      isPublished(w);
      assert.equal(w.state.issues.length, 1);
    });

  it('has a name for every step that the issue can be about', () => {
    const [report] = steps('report');
    for (const { id } of steps('release-extension'))
      assert.match(report.script, new RegExp(`\\n  ${id}: `));
  });

  it('keeps one issue for one commit, and the release watch finds it', async () => {
    const w = await start({ before: null });
    await w.run({ fail: 'build' });
    await w.run({ fail: 'smoke', failedOnly: true });
    assert.equal(w.state.issues.length, 1);
    const [issue] = w.state.issues;
    assert.match(issue.title, /@smoke/);
    assert.match(issue.comments[0], /tried again, and failed at a main flow/);
    assert.match(issue.body, /There is no earlier version/);

    const at = '2026-12-16T12:00:00Z';
    const run = {
      databaseId: 7,
      headSha: w.sha(),
      status: 'completed',
      conclusion: 'failure',
      url: 'u',
    };
    const outcome = outcomeOf(run, [], [{ ...issue, createdAt: at }], at, 'extension');
    assert.deepEqual([outcome.outcome, outcome.tag, outcome.issue], ['failed', 'v1.1.0', 1]);

    // The same version from a commit that fixes it is another try.
    w.merge('1.1.0');
    await w.run({ fail: 'build' });
    assert.equal(w.state.issues.length, 2);
  });

  it('does nothing when the same commit is published already', async () => {
    const w = await start();
    await w.run();
    const before = JSON.stringify(w.state.releases);
    const out = await w.run();
    assert.ok(out.ok, out.log);
    assert.deepEqual(out.ran, ['plan', 'look']);
    assert.match(out.log, /published already, so there is nothing to do/);
    assert.equal(JSON.stringify(w.state.releases), before);
  });

  it('counts a release as published when only the answer got lost', async () => {
    const w = await start();
    w.state.fail['PATCH releases/'] = 'lost';
    const out = await w.run();
    assert.ok(out.ok, out.log);
    isPublished(w);
  });

  it("refuses another commit's tag, a newer release, and a published one without its files", async () => {
    for (const [change, why] of /** @type {[(w: World) => void, RegExp][]} */ ([
      [(w) => (w.state.tags['v1.1.0'] = 'b'.repeat(40)), /v1\.1\.0 is another commit, bbbbbbb/],
      [(w) => w.release('v1.2.0', w.sha()), /v1\.2\.0 is released already/],
      [(w) => w.release('v1.1.0', w.sha()), /published without its files/],
    ])) {
      const w = await start();
      change(w);
      const out = await w.run();
      assert.deepEqual(out.ran, ['plan', 'look', 'report']);
      assert.match(out.errors[0], why);
      assert.match(w.state.issues[0].body, why);
    }
  });

  it("leaves a person's draft alone, and deletes only its own", async () => {
    const w = await start();
    const theirs = w.release('v1.1.0', w.sha(), { draft: true, author: { login: 'someone' } });
    const out = await w.run();
    assert.deepEqual(out.ran, ['plan', 'look', 'report']);
    assert.match(out.errors[0], /made a draft for v1\.1\.0 by hand/);
    assert.deepEqual(w.mine(), [theirs]);

    w.state.releases.splice(w.state.releases.indexOf(theirs), 1);
    const other = w.release('v2.0.0', w.sha(), { draft: true });
    w.release('v1.1.0', w.sha(), { draft: true });
    assert.ok((await w.run()).ok);
    isPublished(w);
    assert.ok(w.state.releases.includes(other));
  });

  it('says what it knows when the machine was lost, and takes no other issue for its own', async () => {
    const w = await start();
    const marker = '<!-- factory:release-rollback v1.1.0 -->';
    const body = `${marker}\nRelease: v1.1.0 (${w.sha().slice(0, 7)}).`;
    w.state.issues.push({ number: 1, body, user: { login: 'someone' }, comments: [] });
    await w.run({ fail: 'build', lost: true });
    assert.equal(w.state.issues.length, 2);
    assert.match(w.state.issues[1].title, /its machine was lost/);
    assert.match(w.state.issues[1].body, /without saying at which step.*isn't published/);

    const late = await start();
    await late.run({ lost: true });
    assert.match(late.state.issues[0].body, /is on the Releases page all the same/);
    assert.deepEqual(late.state.issues[0].user, BOT);
  });
});

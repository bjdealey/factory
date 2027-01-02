// @ts-check
// CP7: product repos are public, so no issue, PR or comment the factory writes names a Railway URL.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  publicGhText,
  quietText,
  redactRailwayUrls,
} from '../../plugins/factory/scripts/lib/public-text.mjs';

describe('quietText', () => {
  it('keeps the words, without what GitHub would act on', () => {
    for (const text of [
      'ask @some-one',
      'as in #12, o/r#3 and GH-4',
      'https://github.com/o/r/issues/5',
    ]) {
      const quiet = quietText(text);
      assert.equal(quiet.replaceAll('\u200b', ''), text);
      assert.doesNotMatch(quiet, /@\w|#\d|GH-\d|github\.com/);
    }
    assert.equal(quietText('costs 5 @ 3, #tag'), 'costs 5 @ 3, #tag');
  });
});

describe('redactRailwayUrls', () => {
  it('swaps each Railway address for the variable that holds it', () => {
    assert.equal(
      redactRailwayUrls(
        'curl -s https://app-staging-1a2b3c4d.up.railway.app/api/todos | head, then E2E_BASE_URL=https://app-staging-1a2b3c4d.up.railway.app pnpm e2e',
      ),
      'curl -s $STAGING_URL/api/todos | head, then E2E_BASE_URL=$STAGING_URL pnpm e2e',
    );
    assert.equal(
      redactRailwayUrls('getaddrinfo ENOTFOUND App-Production-1a2b.UP.railway.app'),
      'getaddrinfo ENOTFOUND $PRODUCTION_URL',
    );
    assert.equal(redactRailwayUrls('see http://worker-x9.up.railway.app.'), 'see <a Railway URL>.');
  });

  it('finds it inside Markdown and in a regular expression', () => {
    const address = 'https://app-staging-1a2b.up.railway.app';
    for (const mark of ['-', '--', '_', '__', '*', '`', '~~', '"', '|']) {
      const out = redactRailwayUrls(`${mark}${address}${mark}`);
      assert.equal(out, `${mark}$STAGING_URL${mark}`);
    }
    assert.equal(redactRailwayUrls('app-staging-1a2b\\.up\\.railway\\.app/x'), '$STAGING_URL/x');
    assert.equal(
      redactRailwayUrls('{"u":"https:\\/\\/app-staging-1.up.railway.app"}'),
      '{"u":"$STAGING_URL"}',
    );
  });

  it('is quick on a long text without breaks', () => {
    const text = 'a'.repeat(200_000);
    const start = performance.now();
    assert.equal(redactRailwayUrls(text), text);
    assert.ok(performance.now() - start < 2000);
  });

  it('leaves other addresses alone, Railway docs and custom domains included', () => {
    const text = 'https://docs.railway.app/guides https://todos.example.com http://localhost:3000';
    assert.equal(redactRailwayUrls(text), text);
  });
});

describe('publicGhText', () => {
  const url = 'https://app-staging-ab12.up.railway.app';
  it('cleans the title, body and stdin of an issue or PR call', () => {
    const out = publicGhText(
      ['issue', 'create', '--title', `${url} is down`, '--body-file', '-', '--label', 'bug'],
      `Check ${url}/healthz`,
    );
    assert.deepEqual(out.args, [
      'issue',
      'create',
      '--title',
      '$STAGING_URL is down',
      '--body-file',
      '-',
      '--label',
      'bug',
    ]);
    assert.equal(out.input, 'Check $STAGING_URL/healthz');
    assert.deepEqual(publicGhText(['pr', 'comment', '3', '-b', url], undefined), {
      args: ['pr', 'comment', '3', '-b', '$STAGING_URL'],
      input: undefined,
    });
  });

  it('cleans every spelling, and a comment', () => {
    for (const flag of ['--title', '-t', '--body', '-b', '--comment', '-c']) {
      for (const args of [[flag, url], [`${flag}=${url}`]]) {
        const out = publicGhText(['issue', 'close', '3', ...args], undefined);
        assert.doesNotMatch(out.args.join(' '), /railway/, args.join(' '));
        assert.match(out.args.join(' '), /\$STAGING_URL/);
      }
    }
  });

  it('changes no other call: setting STAGING_URL must keep its value', () => {
    const args = ['variable', 'set', 'STAGING_URL', '--body', url];
    assert.deepEqual(publicGhText(args, undefined), { args, input: undefined });
    const api = publicGhText(['api', 'repos/o/r', '--input', '-'], `{"x":"${url}"}`);
    assert.equal(api.input, `{"x":"${url}"}`);
  });
});

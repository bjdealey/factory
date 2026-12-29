import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';
import { release } from '../../../scripts/release.ts';
import { createApp } from './app.ts';

describe('/healthz', () => {
  test('reports the release it runs, and is never cached', async () => {
    const app = createApp({
      release: { sha: 'abc123', version: '1.2.3', environment: 'test' },
    });
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ status: 'ok', sha: 'abc123', version: '1.2.3' });
  });
});

describe('/api', () => {
  test('answers hello, and 404s unknown API paths as JSON', async () => {
    const app = createApp({ release: { sha: 'x', version: '0.0.0', environment: 'test' } });
    expect((await app.request('/api/hello')).status).toBe(200);
    const missing = await app.request('/api/nope');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not found' });
  });

  test('reports errors and hides their details', async () => {
    const seen: unknown[] = [];
    const app = createApp({
      release: { sha: 'x', version: '0.0.0', environment: 'test' },
      onError: (e) => seen.push(e),
    });
    // Routes added after createApp come after its /api/* catch-all, so use another path.
    app.get('/boom', () => {
      throw new Error('secret detail');
    });
    const res = await app.request('/boom');
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret detail');
    expect(seen).toHaveLength(1);
  });
});

describe('/api/debug-sentry', () => {
  const start = (environment: string) => {
    const seen: unknown[] = [];
    const clock = { ms: 1_000_000 };
    const app = createApp({
      release: { sha: 'x', version: '0.0.0', environment },
      onError: (e) => seen.push(e),
      now: () => clock.ms,
    });
    const send = async (query: string) => {
      const res = await app.request(`/api/debug-sentry${query}`, { method: 'POST' });
      return { status: res.status, body: (await res.json()) as unknown };
    };
    return { app, seen, clock, send };
  };

  test('reports one error, whose message holds only the id', async () => {
    const { app, seen, send } = start('staging');
    expect(await send('?id=12345678901234567890&note=hello')).toEqual({
      status: 202,
      body: { id: '12345678901234567890' },
    });
    expect(seen).toEqual([new Error('factory staging check 12345678901234567890')]);
    expect((await app.request('/api/debug-sentry?id=2')).status).toBe(404);
  });

  test('exists everywhere outside production', async () => {
    const { send } = start('development');
    expect((await send('?id=1')).status).toBe(202);
  });

  test("doesn't exist in production", async () => {
    const { seen, send } = start('production');
    expect(await send('?id=1')).toEqual({ status: 404, body: { error: 'not found' } });
    expect(seen).toEqual([]);
  });

  test('refuses an id that is not 1 to 20 digits, without using up a report', async () => {
    const { seen, send } = start('staging');
    for (const query of [
      '',
      '?id=',
      '?id=abc',
      '?id=1a',
      '?id=-1',
      '?id=1%0A',
      `?id=${'1'.repeat(21)}`,
    ]) {
      expect(await send(query), query).toEqual({ status: 400, body: { error: 'bad id' } });
    }
    expect(seen).toEqual([]);
    expect((await send('?id=1')).status).toBe(202);
  });

  test('accepts one report every 10 seconds, and 20 in all', async () => {
    const { seen, clock, send } = start('staging');
    const refused = { status: 429, body: { error: 'too many requests' } };
    expect((await send('?id=1')).status).toBe(202);
    clock.ms += 9_999;
    expect(await send('?id=2')).toEqual(refused);
    clock.ms += 1;
    expect((await send('?id=2')).status).toBe(202);
    for (let id = 3; id <= 20; id += 1) {
      clock.ms += 10_000;
      expect((await send(`?id=${id}`)).status).toBe(202);
    }
    clock.ms += 3_600_000;
    expect(await send('?id=21')).toEqual(refused);
    expect(seen).toHaveLength(20);
  });
});

describe('release()', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-'));
  const info = pathToFileURL(join(dir, 'build-info.json'));
  const railway = { RAILWAY_GIT_COMMIT_SHA: 'railway1', RAILWAY_ENVIRONMENT_NAME: 'staging' };

  test('is dev in development with nothing to go on', () => {
    expect(release({}, info)).toMatchObject({ sha: 'dev', environment: 'development' });
  });

  test('uses build-info.json for release.yml builds (railway up sets no commit)', () => {
    writeFileSync(
      info,
      JSON.stringify({ sha: 'ci1', version: '9.9.9', environment: 'production' }),
    );
    expect(release({ RAILWAY_ENVIRONMENT_NAME: 'production' }, info)).toEqual({
      sha: 'ci1',
      version: '9.9.9',
      environment: 'production',
    });
  });

  test('prefers Railway’s commit on GitHub-triggered deploys, even if build-info.json exists', () => {
    writeFileSync(info, JSON.stringify({ sha: 'stale', environment: 'production' }));
    expect(release(railway, info)).toMatchObject({ sha: 'railway1', environment: 'staging' });
  });
});

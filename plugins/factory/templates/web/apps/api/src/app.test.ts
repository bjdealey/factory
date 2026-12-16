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

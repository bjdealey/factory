import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import * as Sentry from '@sentry/node';
import { afterEach, expect, test } from 'vitest';
import { createApp } from './app.ts';
import { initSentry, reportError } from './sentry.ts';

afterEach(() => Sentry.close());

// What really leaves for Sentry, from a real request: the SDK adds the request by itself.
test('the staging test error carries nothing of the request but its id', async () => {
  const sent: string[] = [];
  const release = { sha: 'abc123', version: '1.0.0', environment: 'staging' };
  initSentry(release, {
    dsn: 'https://key@sentry.invalid/1',
    transport: (options) =>
      Sentry.createTransport(options, (request) => {
        sent.push(String(request.body));
        return Promise.resolve({ statusCode: 200 });
      }),
  });
  const app = createApp({ release, onError: reportError });
  app.get('/boom', () => {
    throw new Error('ordinary error');
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { cookie: 'c=marker-cookie', 'x-test': 'marker-header' };
  try {
    await fetch(`${base}/api/debug-sentry?id=42&note=marker-query`, {
      method: 'POST',
      headers: {
        ...headers,
        'x-forwarded-for': '203.0.113.9',
        'sentry-trace': `${'ab'.repeat(16)}-${'cd'.repeat(8)}-1`,
        baggage: 'sentry-environment=marker-baggage,sentry-transaction=marker-baggage',
      },
    });
    await fetch(`${base}/boom?note=marker-query`, { headers });
    await Sentry.flush(2000);
  } finally {
    server.close();
  }
  const check = sent.filter((body) => body.includes('factory staging check 42'));
  expect(check).toHaveLength(1);
  expect(check[0]).toContain('"release":"abc123"');
  expect(check[0]).toContain('"environment":"staging"');
  expect(check[0]).not.toMatch(/marker-|203\.0\.113\.9|(?:ab){16}|(?:cd){8}/);
  // Other errors keep their request, so this test would notice if the SDK stopped adding it.
  expect(sent.find((body) => body.includes('ordinary error'))).toContain('marker-query');
});

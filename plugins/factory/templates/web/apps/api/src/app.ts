import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { productName } from '@{{name}}/shared';
import type { Release } from '../../../scripts/release.ts';

export interface AppOptions {
  release: Release;
  /** The built SPA (apps/web/dist), relative to the working directory. Omit to serve no files. */
  webDist?: string;
  onError?: (error: unknown) => void;
  /** The time in milliseconds; tests set it. */
  now?: () => number;
}

/** How the message of Verify's test error starts; its id follows. */
export const TEST_ERROR = 'factory staging check ';
const TEST_ERROR_GAP_MS = 10_000;
const TEST_ERROR_LIMIT = 20;

/** The whole product behind one Railway service: /healthz, /api/* and the SPA. */
export function createApp({ release, webDist, onError, now = Date.now }: AppOptions) {
  const app = new Hono();

  // Railway switches traffic to a new deploy only after this returns 2xx; the release smoke
  // check waits until it reports the SHA it just deployed.
  app.get('/healthz', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ status: 'ok', sha: release.sha, version: release.version });
  });

  app.get('/api/hello', (c) => c.json({ message: `Hello from ${productName}` }));

  // Verify's staging check (staging-sentry.yml) posts here, then looks for the error in Sentry.
  // Anyone can call it, so it reports nothing from the request but the id, and only a few times
  // per process. Production doesn't have it.
  if (release.environment !== 'production') {
    let sent = 0;
    let last = -Infinity;
    app.post('/api/debug-sentry', (c) => {
      const id = c.req.query('id') ?? '';
      if (!/^\d{1,20}$/.test(id)) return c.json({ error: 'bad id' }, 400);
      const at = now();
      if (sent >= TEST_ERROR_LIMIT || at - last < TEST_ERROR_GAP_MS) {
        return c.json({ error: 'too many requests' }, 429);
      }
      sent += 1;
      last = at;
      onError?.(new Error(`${TEST_ERROR}${id}`));
      return c.json({ id }, 202);
    });
  }

  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

  if (webDist) {
    app.use('/*', serveStatic({ root: webDist }));
    app.get('*', serveStatic({ path: `${webDist}/index.html` }));
  }

  app.onError((error, c) => {
    onError?.(error);
    return c.json({ error: 'internal error' }, 500);
  });
  return app;
}

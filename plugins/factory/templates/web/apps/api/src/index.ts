import { serve } from '@hono/node-server';
import { release } from '../../../scripts/release.ts';
import { createApp } from './app.ts';
import { initSentry, reportError } from './sentry.ts';

// Railway starts this from the repo root: node apps/api/src/index.ts (Node strips the types).
const current = release();
initSentry(current);
const app = createApp({
  release: current,
  webDist: process.env.WEB_DIST ?? 'apps/web/dist',
  onError: reportError,
});
const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port }, () => {
  console.log(`{{name}} ${current.version} (${current.sha}) listening on :${port}`);
});

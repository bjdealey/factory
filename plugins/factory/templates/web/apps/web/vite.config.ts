import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { release } from '../../scripts/release.ts';

// Source maps are "hidden": built, but not linked from the JS. The build script then gives each
// file a Sentry debug ID (`sentry-cli sourcemaps inject`, which needs no token), and release.yml
// uploads the maps. The same build runs in CI and on Railway, so the IDs match.
const current = release();

export default defineConfig({
  plugins: [react()],
  build: { sourcemap: 'hidden' },
  define: {
    __RELEASE__: JSON.stringify(current.sha),
    __ENVIRONMENT__: JSON.stringify(current.environment),
  },
  server: { proxy: { '/api': 'http://localhost:3000', '/healthz': 'http://localhost:3000' } },
});

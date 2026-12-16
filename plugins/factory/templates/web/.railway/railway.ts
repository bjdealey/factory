// The app service's Railway settings, per environment. Railway doesn't read this file during
// deploys: `railway config apply --environment <name>` writes it to Railway, in setup. Run
// `railway config plan --environment <name> --detailed-exit-code` to check Railway still matches
// it (exit 0) or not (exit 2).
//
// - staging deploys itself from `develop`, once CI passes there.
// - production has no source: only release.yml deploys it (`railway up`), when you merge a
//   release PR into main. Applying to production is your setup step; Claude can't.
//
// Variables stay yours: this file never reads or writes them.
import { defineRailway, github, project, service } from 'railway/iac';

// Backticks keep Prettier from rewrapping these two lines, however long the names are.
const repo = `{{repo}}`;
const name = `{{name}}`;

export default defineRailway((ctx) => {
  const production = ctx.environment === 'production';
  const app = service('app', {
    source: production ? undefined : github(repo, { branch: 'develop', checkSuites: true }),
    build: 'pnpm build',
    start: 'node apps/api/src/index.ts',
    // Railway switches traffic to a new deploy only once this answers 2xx.
    healthcheck: '/healthz',
    healthcheckTimeout: 300,
    // Runs before each deploy; if it fails, the deploy doesn't go ahead.
    preDeploy: 'pnpm db:migrate',
  });
  return project(name, { variables: { managed: false }, resources: [app] });
});

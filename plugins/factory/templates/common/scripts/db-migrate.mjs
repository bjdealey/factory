// @ts-check
// `pnpm db:migrate`: Railway runs it before each deploy (deploy.preDeployCommand); if it fails,
// the deploy doesn't go ahead. Migrations must be expand/contract, so the previous release
// still works against the new schema and a rollback is always safe.
//
// Until the product has a database this does nothing. When Define adds one, replace this with
// the migration tool's command (for example `drizzle-kit migrate`).
if (!process.env.DATABASE_URL) {
  console.log('db:migrate: no DATABASE_URL, so no migrations to run');
  process.exit(0);
}
console.warn('db:migrate: DATABASE_URL is set, but no migration tool is configured yet');

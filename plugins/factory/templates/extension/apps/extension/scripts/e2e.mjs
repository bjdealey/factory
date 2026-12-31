// Runs the flows, for `pnpm e2e`. What follows is Playwright's: `pnpm e2e -- settings` runs the flows whose file has that
// in its name, and fails when there are none.
//
// Playwright ignores all that comes after a `--`, which pnpm passes on. Given to it as it is, that command would run every flow, and
// pass for one that doesn't exist. Don't edit this: the release's evidence rests on it.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const run = spawnSync(
  process.execPath,
  [createRequire(import.meta.url).resolve('@playwright/test/cli'), 'test', ...args],
  { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit' },
);
if (run.error) console.error(run.error.message);
process.exitCode = run.status ?? 1;

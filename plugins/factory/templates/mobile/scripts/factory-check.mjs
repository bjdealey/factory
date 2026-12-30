// @ts-check
// `pnpm factory:check`: what the factory's quality gate runs before Claude may finish.
// Typecheck, lint, then the tests affected by changes since FACTORY_BASE (set by the gate:
// origin/develop, or origin/main for hotfixes). With no base, every test runs. Shared code is
// tested with Vitest, and the app with Jest.
import { spawnSync } from 'node:child_process';

const base = process.env.FACTORY_BASE ?? '';
if (base && !/^[\w./-]+$/.test(base)) {
  console.error(`factory:check: unexpected base ref "${base}"`);
  process.exit(1);
}

/**
 * Files that no app test imports, but that change how every one of them runs. Vitest has such a list
 * built in; Jest doesn't.
 */
const RUNS_EVERY_APP_TEST =
  /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|sentry\.config\.json|tsconfig\.base\.json|apps\/mobile\/[^/]+\.(?:json|[cm]?[jt]s))$/;

/** Whether only the affected app tests can run. If git can't say what changed, they all run. */
function onlyAffected() {
  if (!base) return false;
  const git = (/** @type {string[]} */ ...args) => spawnSync('git', args, { encoding: 'utf8' });
  const changed = git('diff', '--name-only', '--no-renames', `${base}...HEAD`);
  const local = git('status', '--porcelain', '--no-renames', '--untracked-files=all');
  if (changed.status !== 0 || local.status !== 0) return false;
  const files = [
    ...changed.stdout.split('\n'),
    ...local.stdout.split('\n').map((line) => line.slice(3)),
  ];
  return !files.some((file) => RUNS_EVERY_APP_TEST.test(file));
}

const steps = [
  ['typecheck', 'pnpm exec tsc --noEmit'],
  ['typecheck', 'pnpm exec tsc --noEmit -p apps/mobile'],
  ['lint', 'pnpm exec eslint .'],
  ['format', 'pnpm exec prettier --check .'],
  ['test', `pnpm exec vitest run --passWithNoTests${base ? ` --changed ${base}` : ''}`],
  [
    'test',
    `pnpm --filter ./apps/mobile exec jest --passWithNoTests${onlyAffected() ? ` --changedSince=${base}` : ''}`,
  ],
];

for (const [name, command] of steps) {
  console.log(`factory:check › ${name}`);
  const result = spawnSync(command, { stdio: 'inherit', shell: true });
  if (result.status !== 0) {
    console.error(`factory:check: ${name} failed`);
    process.exit(result.status ?? 1);
  }
}
console.log('factory:check: all passed');

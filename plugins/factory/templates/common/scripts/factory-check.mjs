// @ts-check
// `pnpm factory:check`: what the factory's quality gate runs before Claude may finish.
// Typecheck, lint, then the tests affected by changes since FACTORY_BASE (set by the gate:
// origin/develop, or origin/main for hotfixes). With no base, every test runs.
import { spawnSync } from 'node:child_process';

const base = process.env.FACTORY_BASE ?? '';
if (base && !/^[\w./-]+$/.test(base)) {
  console.error(`factory:check: unexpected base ref "${base}"`);
  process.exit(1);
}

const steps = [
  ['typecheck', 'pnpm exec tsc --noEmit'],
  ['lint', 'pnpm exec eslint .'],
  ['format', 'pnpm exec prettier --check .'],
  ['test', `pnpm exec vitest run --passWithNoTests${base ? ` --changed ${base}` : ''}`],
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

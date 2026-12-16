// @ts-check
// Stands in for pnpm in the quality-gate tests. `pnpm -s factory:check` behaves as check.json
// in the current folder says: { "exit": 1, "output": "...", "sleepMs": 0 }. Each run is
// counted in pnpm-calls.log.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

appendFileSync(
  'pnpm-calls.log',
  `${process.argv.slice(2).join(' ')} base=${process.env.FACTORY_BASE}\n`,
);
const plan = existsSync('check.json')
  ? JSON.parse(readFileSync('check.json', 'utf8'))
  : { exit: 0, output: '' };
if (plan.sleepMs) await new Promise((done) => setTimeout(done, plan.sleepMs));
process.stdout.write(plan.output ?? '');
process.exitCode = plan.exit ?? 0;

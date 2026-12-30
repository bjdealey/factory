// @ts-check
// Stands in for the plugin's scripts/ledger.mjs: records its arguments in FAKE_LEDGER_LOG.
import { appendFileSync } from 'node:fs';

appendFileSync(String(process.env.FAKE_LEDGER_LOG), `${JSON.stringify(process.argv.slice(2))}\n`);
process.stdout.write('blocked\n');

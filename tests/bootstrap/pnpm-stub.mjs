// @ts-check
// A pnpm stand-in for new-repo tests (FACTORY_PNPM_BIN): `install` writes a lockfile.
import { writeFileSync } from 'node:fs';

if (process.argv[2] !== 'install') process.exit(1);
writeFileSync('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");

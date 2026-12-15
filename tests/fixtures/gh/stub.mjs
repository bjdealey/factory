// @ts-check
// Stands in for `gh` in tests. FACTORY_GH_BIN points here and FACTORY_GH_FIXTURES at a folder
// of recorded JSON. It answers only the read-only calls `ledger rebuild`, `status` and `doctor`
// make, logs each call to FACTORY_GH_LOG if set, and fails like an offline gh when
// FACTORY_GH_OFFLINE=1. `auth status` succeeds unless FACTORY_GH_SIGNED_OUT=1.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (process.env.FACTORY_GH_LOG) {
  appendFileSync(process.env.FACTORY_GH_LOG, `${JSON.stringify(args)}\n`);
}
if (process.env.FACTORY_GH_OFFLINE === '1') {
  process.stderr.write('error connecting to api.github.com\ncheck your internet connection\n');
  process.exit(1);
}

if (args[0] === 'auth' && args[1] === 'status') {
  if (process.env.FACTORY_GH_SIGNED_OUT === '1') {
    process.stderr.write(
      'You are not logged into any GitHub hosts. To log in, run: gh auth login\n',
    );
    process.exit(1);
  }
  process.stdout.write('github.com\n  Logged in to github.com account octo (keyring)\n');
  process.exit(0);
}

const label = args.includes('--label') ? args[args.indexOf('--label') + 1] : undefined;
/** @type {Record<string, string | undefined>} */
const files = {
  'repo view': 'repo.json',
  'issue list': label === undefined ? 'issues-open.json' : 'issues.json',
  'release list': 'releases.json',
  'pr list':
    label === 'factory:spec'
      ? 'pr-spec.json'
      : label === 'factory:release'
        ? 'pr-release.json'
        : label === undefined
          ? 'pr-open.json'
          : undefined,
};
const file = files[`${args[0]} ${args[1]}`];
if (!file) {
  process.stderr.write(`stub gh: no fixture for: gh ${args.join(' ')}\n`);
  process.exit(1);
}
const path = join(process.env.FACTORY_GH_FIXTURES ?? '', file);
process.stdout.write(existsSync(path) ? readFileSync(path, 'utf8') : '[]');

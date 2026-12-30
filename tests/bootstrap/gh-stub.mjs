// @ts-check
// A gh stand-in for new-repo tests (FACTORY_GH_BIN). State lives in GH_STUB_DIR: `created`
// marks the repo as existing, remote.git is its bare repo, and calls.log records every call.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.GH_STUB_DIR ?? '.';
const args = process.argv.slice(2);
appendFileSync(join(dir, 'calls.log'), `${JSON.stringify(args)}\n`);
const created = join(dir, 'created');
const remote = join(dir, 'remote.git');
const is = (/** @type {string[]} */ ...prefix) => prefix.every((p, k) => args[k] === p);

if (is('api', 'user')) {
  process.stdout.write('{"login":"tester","id":42}\n');
} else if (is('repo', 'view') && args.includes('url')) {
  process.stdout.write(`${remote}\n`);
} else if (is('repo', 'view')) {
  if (!existsSync(created)) {
    process.stderr.write(
      `GraphQL: Could not resolve to a Repository with the name '${args[2]}'.\n`,
    );
    process.exit(1);
  }
  process.stdout.write('{"name":"x"}\n');
} else if (is('repo', 'create')) {
  execFileSync('git', ['init', '-q', '--bare', remote]);
  writeFileSync(created, '');
} else if (is('pr', 'create')) {
  process.stdout.write('https://github.com/tester/demo-app/pull/1\n');
} else if (is('pr', 'list')) {
  process.stdout.write('[]\n');
} else if (is('label', 'create')) {
  // recorded in calls.log
} else {
  process.stderr.write(`gh stub: no answer for ${args.join(' ')}\n`);
  process.exit(1);
}

// Runs the flows, for `pnpm e2e`. `pnpm e2e -- settings` runs those whose file, in e2e/, has that in its name, and fails when
// there are none. The options are Playwright's, but only those below.
//
// Playwright would do neither: it ignores what comes after a `--`, which pnpm passes on, and it looks for a name in the whole
// path, where the folder that the repo is in has it too. So every flow would run, and pass for one that isn't there.
// Don't edit this: the release's evidence rests on it.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));
/** The options that it takes, with a value and without. With others, such as --list or --shard, no flow may run, and it would still pass. */
const WITH_VALUE = /^(?:-[cgj]|--(?:config|grep|output|reporter|timeout|trace|workers))$/;
const ALONE = /^(?:-x|--headed)$/;

const flows = readdirSync(join(app, 'e2e'), { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file));

/** The flows of that name, each as a pattern for its whole path. @param {string} word */
function named(word) {
  const name = word.replaceAll('\\', '/').replace(/^(?:\.\/)?(?:apps\/extension\/)?(?:e2e\/)?/, '');
  const found = name ? flows.filter((flow) => flow.includes(name)) : [];
  if (!found.length) throw new Error(`no flow in apps/extension/e2e has "${word}" in its name`);
  return found.map((flow) => {
    const path = join(app, 'e2e', flow).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    return `^${path}$`;
  });
}

function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  /** @type {string[]} */
  const given = [];
  for (let i = 0; i < args.length; i += 1) {
    const [option, ...value] = args[i].split('=');
    if (!option.startsWith('-')) given.push(...named(args[i]));
    else if (WITH_VALUE.test(option) && value.length) given.push(args[i]);
    else if (WITH_VALUE.test(option) && i + 1 < args.length) given.push(args[i], args[(i += 1)]);
    else if (ALONE.test(args[i])) given.push(args[i]);
    else throw new Error(`pnpm e2e doesn't take ${args[i]}: it could pass without running a flow`);
  }
  // All of them, also when a config says to run only a part, which could be none.
  const run = spawnSync(
    process.execPath,
    [
      createRequire(import.meta.url).resolve('@playwright/test/cli'),
      'test',
      '--shard=1/1',
      ...given,
    ],
    { cwd: app, stdio: 'inherit' },
  );
  if (run.error) throw run.error;
  return run.status ?? 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

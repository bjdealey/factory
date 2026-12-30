// @ts-check
// A pretend cloud session for tests: gh.mjs answers through REST, and GitHub is stub.mjs.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ghJson } from '../../../plugins/factory/scripts/lib/gh.mjs';

const fixture = (/** @type {string} */ name) => fileURLToPath(new URL(name, import.meta.url));
/** The recorded answers, by path. */
export const recorded = JSON.parse(readFileSync(fixture('answers.json'), 'utf8'));
/** A temporary folder for the test file. Remove it with removeClouds in `after()`. */
export const dir = mkdtempSync(join(tmpdir(), 'factory-gh-rest-'));
export const removeClouds = () => rmSync(dir, { recursive: true, force: true });

let count = 0;
/** A cloud session whose GitHub gives these answers on top of the recorded ones. */
export function cloud(/** @type {Record<string, unknown>} */ answers = {}) {
  count += 1;
  const file = join(dir, `answers-${count}.json`);
  const log = join(dir, `log-${count}.txt`);
  writeFileSync(file, JSON.stringify(answers));
  writeFileSync(log, '');
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...process.env,
    GH_REPO: '',
    FACTORY_GH_BIN: fixture('stub.mjs'),
    FACTORY_GH_REST: '1',
    FACTORY_GH_ANSWERS: file,
    FACTORY_GH_LOG: log,
  };
  const calls = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line.split('\t')[0]));
  /** The changes made: method, path and what was sent. */
  const writes = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('["api","-X"'))
      .map((line) => {
        const [args, sent] = line.split('\t');
        const [, , method, path] = JSON.parse(args);
        return [
          `${method} ${path.replace('repos/octo/todo-app', '')}`,
          ...(sent ? [JSON.parse(sent)] : []),
        ];
      });
  return { env, calls, writes, json: (/** @type {string[]} */ ...args) => ghJson(args, { env }) };
}

// @ts-check
// A gh stand-in for merge-bump.mjs (FACTORY_GH_BIN). State lives in GH_STUB_DIR/state.json:
//   { pr: {state, isDraft, baseRefName, headRefName, headRefOid, files: [{path}]},
//     prAfterChecks?: the PR as a later view sees it,
//     checks: [[{name, bucket, link}] | 'none', ...]  one answer per `gh pr checks`, the last repeats,
//     developVersion: string, mergeError?: string }
// Every call is appended to calls.log as a JSON array.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.GH_STUB_DIR ?? '.';
const args = process.argv.slice(2);
appendFileSync(join(dir, 'calls.log'), `${JSON.stringify(args)}\n`);
const path = join(dir, 'state.json');
const state = JSON.parse(readFileSync(path, 'utf8'));
const save = () => writeFileSync(path, JSON.stringify(state));
const is = (/** @type {string[]} */ ...prefix) => prefix.every((p, k) => args[k] === p);
/** @param {string} text @param {number} [code] */
const fail = (text, code = 1) => {
  process.stderr.write(`${text}\n`);
  process.exit(code);
};

if (is('pr', 'view')) {
  if (state.views > 0 && state.prAfterChecks) state.pr = state.prAfterChecks;
  state.views = (state.views ?? 0) + 1;
  save();
  process.stdout.write(JSON.stringify(state.pr));
} else if (is('pr', 'checks')) {
  const answer = state.checks.length > 1 ? state.checks.shift() : state.checks[0];
  save();
  if (answer === 'none') fail("no checks reported on the 'chore/version-0.1.0' branch");
  process.stdout.write(JSON.stringify(answer));
  const buckets = answer.map((/** @type {{ bucket: string }} */ c) => c.bucket);
  if (buckets.includes('fail')) process.exit(1);
  if (buckets.includes('pending')) process.exit(8);
} else if (is('pr', 'merge')) {
  if (state.mergeError) fail(state.mergeError);
  state.pr.state = 'MERGED';
  save();
} else if (is('api', '-X', 'DELETE')) {
  // Deleting the merged branch.
} else if (is('api') && /contents\/package\.json\?ref=develop$/.test(args[1] ?? '')) {
  const text = JSON.stringify({ name: 'p', version: state.developVersion });
  process.stdout.write(JSON.stringify({ content: Buffer.from(text).toString('base64') }));
} else {
  fail(`gh stub: unsupported command: ${args.join(' ')}`);
}

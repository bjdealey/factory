// @ts-check
// Stands in for `gh` in preview-mobile.test.mjs. PREVIEW_STATE names a JSON file:
// {runs: [[…], …], jobs, settings, logs: {id: text}, fail: {pattern: times}}. Each list of runs is one
// answer; the last one repeats. It answers `gh api` and `gh repo view` only, and logs each call.
import { readFileSync, writeFileSync } from 'node:fs';

const file = String(process.env.PREVIEW_STATE);
const state = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const path = args[1] ?? '';
state.calls.push(args.join(' '));

/** @param {string} text */
const say = (text) => {
  writeFileSync(file, JSON.stringify(state));
  process.stdout.write(text);
  process.exit(0);
};
/** @param {string} text */
const fail = (text) => {
  writeFileSync(file, JSON.stringify(state));
  process.stderr.write(`gh: ${text}\n`);
  process.exit(1);
};

for (const [pattern, times] of Object.entries(state.fail ?? {})) {
  if (path.includes(pattern) && times > 0) {
    state.fail[pattern] = times - 1;
    fail('Server Error (HTTP 502)');
  }
}
if (args[0] === 'repo') say(JSON.stringify({ nameWithOwner: 'octo/demo' }));
if (args[0] !== 'api' || args.length !== 2) fail(`not expected: ${args.join(' ')}`);
if (path.includes('/workflows/mobile-preview.yml/runs?')) {
  const runs = state.runs.length > 1 ? state.runs.shift() : state.runs[0];
  say(JSON.stringify({ workflow_runs: runs }));
}
if (/\/actions\/runs\/\d+\/jobs\?/.test(path)) say(JSON.stringify({ jobs: state.jobs }));
const log = /\/actions\/jobs\/(\d+)\/logs$/.exec(path)?.[1];
if (log && state.logs[log] !== undefined) say(state.logs[log]);
if (path.includes('/contents/.factory/product.json?ref=') && state.settings)
  say(JSON.stringify({ content: Buffer.from(state.settings).toString('base64') }));
fail('Not Found (HTTP 404)');

// @ts-check
// Stands in for `gh` in preview-mobile.test.mjs. PREVIEW_STATE names a JSON file:
// {runs: [[…], …], jobs, settings, logs: {id: text}, fail: {pattern: times}}. Each list of runs is one
// answer; the last one repeats. `attempts` lists the jobs of each attempt: running the failed jobs again
// goes on to the next. It answers `gh api` and `gh repo view` only, and logs each call.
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
const again = /\/actions\/runs\/\d+\/rerun-failed-jobs$/;
if (args[0] === 'api' && args[1] === '-X' && args[2] === 'POST' && again.test(args[3])) {
  if (state.refuse) fail('Resource not accessible (HTTP 403)');
  state.attempt = (state.attempt ?? 1) + 1;
  say('{}');
}
if (args[0] !== 'api' || args.length !== 2) fail(`not expected: ${args.join(' ')}`);
if (path.includes('/workflows/mobile-preview.yml/runs?')) {
  const runs = state.runs.length > 1 ? state.runs.shift() : state.runs[0];
  const { attempt = 1 } = state;
  say(
    JSON.stringify({
      workflow_runs: runs.map((/** @type {any} */ r) => ({ ...r, run_attempt: attempt })),
    }),
  );
}
if (/\/actions\/runs\/\d+\/jobs\?/.test(path)) {
  const jobs = state.attempts ? state.attempts[(state.attempt ?? 1) - 1] : state.jobs;
  say(JSON.stringify({ jobs: jobs ?? state.attempts.at(-1) }));
}
if (path.endsWith('/annotations'))
  say(JSON.stringify((state.notes ?? []).map((/** @type {string} */ message) => ({ message }))));
if (path.endsWith('/git/ref/heads/develop') && state.develop === null)
  fail('Bad Gateway (HTTP 502)');
if (path.endsWith('/git/ref/heads/develop'))
  say(JSON.stringify({ object: { sha: state.develop } }));
const log = /\/actions\/jobs\/(\d+)\/logs$/.exec(path)?.[1];
if (log && state.logs[log] !== undefined) say(state.logs[log]);
if (path.includes('/contents/.factory/product.json?ref=') && state.settings)
  say(JSON.stringify({ content: Buffer.from(state.settings).toString('base64') }));
fail('Not Found (HTTP 404)');

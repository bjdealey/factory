// @ts-check
// A gh stand-in for verify-plan.mjs and its Sentry check (FACTORY_GH_BIN). State lives in
// GH_STUB_DIR/state.json:
//   { variables: [name], secrets: [name], releases: [...], issues: [...], ciSha: string,
//     runs: [{databaseId, displayTitle, status, conclusion, url, readsLeft?}]  staging-sentry runs
//     dispatched?: a run to add when the workflow is started,
//     notes: { <run id>: [{title, message}] }, broken?: a command that fails, such as 'run list' }
// A run without notes has the script's own notice that all is well.
// A run with readsLeft is in progress until it has been listed that many times. Every call is
// appended to calls.log as a JSON array.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.GH_STUB_DIR ?? '.';
const args = process.argv.slice(2);
appendFileSync(join(dir, 'calls.log'), `${JSON.stringify(args)}\n`);
const path = join(dir, 'state.json');
const state = JSON.parse(readFileSync(path, 'utf8'));
const save = () => writeFileSync(path, JSON.stringify(state));
const command = args.slice(0, 2).join(' ');
/** @param {string} name */
const flag = (name) => args[args.indexOf(name) + 1];
/** @param {unknown} value */
const print = (value) => process.stdout.write(JSON.stringify(value));
/** @param {string} text */
const fail = (text) => {
  process.stderr.write(`${text}\n`);
  process.exit(1);
};
const names = (/** @type {string[]} */ list) => list.map((name) => ({ name }));

if (state.broken === command) fail('HTTP 502: Bad Gateway');
if (command === 'auth status') process.stdout.write('ok');
else if (command === 'variable list') print(names(state.variables));
else if (command === 'secret list') print(names(state.secrets));
else if (command === 'release list') print(state.releases ?? []);
else if (command === 'pr list') print(state.prs ?? []);
else if (command === 'issue list') {
  print(flag('--label') === 'factory:found-in-verify' ? (state.issues ?? []) : []);
} else if (command === 'run list' && flag('--workflow') === 'ci.yml') {
  const run = { databaseId: 1, headSha: state.ciSha, status: 'completed', conclusion: 'success' };
  print([{ ...run, url: 'https://github.com/o/r/actions/runs/1' }]);
} else if (command === 'run list' && args.includes('--commit')) {
  print([]);
} else if (command === 'run list' && flag('--workflow') === 'staging-sentry.yml') {
  print(
    state.runs.map((/** @type {any} */ run) =>
      run.readsLeft > 0 ? { ...run, status: 'in_progress', conclusion: '' } : run,
    ),
  );
  for (const run of state.runs) if (run.readsLeft > 0) run.readsLeft -= 1;
  save();
} else if (command === 'workflow run') {
  if (state.dispatched) state.runs.unshift(state.dispatched);
  save();
} else if (args[0] === 'api') {
  const jobs = /^repos\/o\/r\/actions\/runs\/(\d+)\/jobs$/.exec(args[1]);
  const notes = /^repos\/o\/r\/check-runs\/(\d+)\/annotations\?per_page=100$/.exec(args[1]);
  // The stub gives a run's job the run's own id.
  if (jobs) print({ jobs: [{ id: Number(jobs[1]) }] });
  else if (notes)
    print(state.notes?.[notes[1]] ?? [{ title: 'staging-sentry', message: 'It arrived.' }]);
  else fail('HTTP 404: Not Found');
} else fail(`gh stub: unsupported command: ${args.join(' ')}`);

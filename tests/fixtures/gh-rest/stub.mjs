// @ts-check
// Stands in for `gh` in a cloud session: it answers `gh api <path>` for octo/todo-app from
// answers.json (recorded from GitHub, names replaced), a page at a time as REST does, and refuses
// the GraphQL commands as the session's proxy does. FACTORY_GH_ANSWERS names a JSON file of
// answers that replace or add to the recorded ones; `{"status": 403, "body": …}` is a failure and
// `{"text": …}` an answer that isn't JSON, such as a job's log.
// `/commits?path=<file>` answers for one file, and `/commits` for the others.
// A write is answered only if named there, as `POST /issues`. A key ending in `@2` answers
// the second and later calls to that path, `@3` the third, and so on. `pr diff` is the text of one, and
// `run` is `{status, stdout, stderr}` for a `gh run` command, and `runs` a list of `{has, stdout}`: the
// JSON for the first one whose arguments include `has`. Each call is logged to FACTORY_GH_LOG if set, with its stdin
// after a tab when it had some.
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const stdin = args.includes('--input') ? readFileSync(0, 'utf8') : '';
const line = JSON.stringify(args);
let before = 0;
if (process.env.FACTORY_GH_LOG) {
  const log = readFileSync(process.env.FACTORY_GH_LOG, 'utf8').split('\n');
  before = log.filter((l) => l.split('\t')[0] === line).length;
  appendFileSync(process.env.FACTORY_GH_LOG, `${line}${stdin ? `\t${stdin}` : ''}\n`);
}
/** @param {string} message @returns {never} */
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

/** @param {string | URL} file */
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const answers = {
  ...read(new URL('answers.json', import.meta.url)),
  ...(process.env.FACTORY_GH_ANSWERS ? read(process.env.FACTORY_GH_ANSWERS) : {}),
};
if (args[0] === 'pr' && args[1] === 'diff' && typeof answers['pr diff'] === 'string') {
  process.stdout.write(answers['pr diff']);
  process.exit(0);
}
for (const { has, stdout } of args[0] === 'run' ? (answers.runs ?? []) : []) {
  if (!args.includes(has)) continue;
  process.stdout.write(JSON.stringify(stdout));
  process.exit(0);
}
if (args[0] === 'run' && answers.run) {
  process.stdout.write(answers.run.stdout);
  process.stderr.write(answers.run.stderr ?? '');
  process.exit(answers.run.status);
}
if (args[0] === 'run' || args.slice(0, 2).join(' ') === 'pr diff') {
  process.stdout.write(`real gh: ${args.join(' ')}\n`);
  process.exit(0);
}
if (args[0] !== 'api')
  fail('GraphQL: HTTP 403: GitHub GraphQL is not available from Claude Code sessions');

const method = args[1] === '-X' ? args[2] : 'GET';
const url = new URL(args[1] === '-X' ? args[3] : args[1], 'https://api.github.com/');
const path = `${method === 'GET' ? '' : `${method} `}${url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '')}`;
const page = Number(url.searchParams.get('page') ?? 1);
const about = url.searchParams.get('path');
let answer =
  answers[`${path}#${page}`] ?? (about && answers[`${path}?path=${about}`]) ?? answers[path];
for (let call = 2; call <= before + 1; call += 1) answer = answers[`${path}@${call}`] ?? answer;
if (answer?.status && answer.body) {
  process.stdout.write(JSON.stringify(answer.body));
  fail(`gh: ${answer.body.message} (HTTP ${answer.status})`);
}
if (answer === undefined) fail('gh: Not Found (HTTP 404)');
if (typeof answer?.text === 'string') {
  process.stdout.write(answer.text);
  process.exit(0);
}
if (method !== 'GET') {
  process.stdout.write(answer === null ? '' : JSON.stringify(answer));
  process.exit(0);
}

// GitHub gives settings 30 at a time, whatever is asked for.
const per = Math.min(
  Number(url.searchParams.get('per_page') ?? 30),
  path.startsWith('/actions/variables') ? 30 : 100,
);
/** @param {any[]} items */
const slice = (items) => items.slice((page - 1) * per, page * per);
const state = url.searchParams.get('state');
const labels = url.searchParams.get('labels')?.split(',') ?? [];
const matching = (/** @type {any[]} */ items) =>
  items.filter(
    (i) =>
      (!state || state === 'all' || i.state === state) &&
      labels.every((l) => i.labels.some((/** @type {any} */ has) => has.name === l)),
  );
const body = Array.isArray(answer)
  ? slice(matching(answer))
  : typeof answer.total_count === 'number'
    ? Object.fromEntries(
        Object.entries(answer).map(([k, v]) => [k, Array.isArray(v) ? slice(v) : v]),
      )
    : answer;
process.stdout.write(JSON.stringify(body));

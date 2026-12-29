// @ts-check
// Stands in for `gh` in a cloud session: it answers `gh api <path>` for octo/todo-app from
// answers.json (recorded from GitHub, names replaced), a page at a time as REST does, and refuses
// the GraphQL commands as the session's proxy does. FACTORY_GH_ANSWERS names a JSON file of
// answers that replace or add to the recorded ones; `{"status": 403, "body": …}` is a failure.
// Each call is logged to FACTORY_GH_LOG if set.
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FACTORY_GH_LOG) {
  appendFileSync(process.env.FACTORY_GH_LOG, `${JSON.stringify(args)}\n`);
}
/** @param {string} message @returns {never} */
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

if (args[0] === 'run' || args.slice(0, 2).join(' ') === 'pr diff') {
  process.stdout.write(`real gh: ${args.join(' ')}\n`);
  process.exit(0);
}
if (args[0] !== 'api')
  fail('GraphQL: HTTP 403: GitHub GraphQL is not available from Claude Code sessions');

/** @param {string | URL} file */
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const answers = {
  ...read(new URL('answers.json', import.meta.url)),
  ...(process.env.FACTORY_GH_ANSWERS ? read(process.env.FACTORY_GH_ANSWERS) : {}),
};
const url = new URL(args[1], 'https://api.github.com/');
const path = url.pathname.replace('/repos/octo/todo-app', '');
const page = Number(url.searchParams.get('page') ?? 1);
const answer = answers[`${path}#${page}`] ?? answers[path];
if (answer?.status && answer.body) {
  process.stdout.write(JSON.stringify(answer.body));
  fail(`gh: ${answer.body.message} (HTTP ${answer.status})`);
}
if (answer === undefined) fail('gh: Not Found (HTTP 404)');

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

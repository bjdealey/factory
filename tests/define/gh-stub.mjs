// @ts-check
// A gh stand-in for the Define tests (FACTORY_GH_BIN). State lives in GH_STUB_DIR:
//   calls.log        every call, one JSON array per line
//   issues.json      the repo's issues: [{number, url, body, labels, state}]; issue create and
//                    issue edit change it
//   pr-sequence.json what each `gh pr view` returns, in turn; the last one repeats. An entry
//                    "FAIL" makes that read fail.
//   api.json         what `gh api <path>` returns, by path; any other path is a 404
//   repo.json        what `gh repo view` returns
//   releases.json    what `gh release list` returns
// GH_STUB_FAIL_CREATE_AT=n makes the nth `gh issue create` of this test fail.
// GH_STUB_FAIL_EDIT=1 makes `gh issue edit` fail once it has changed the issue.
// issue-later.json  what `gh issue view` says over what issues.json has
// GH_STUB_LISTEN: event (default) | timeout | unsupported | broken, for `gh event listen`.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.GH_STUB_DIR ?? '.';
const args = process.argv.slice(2);
appendFileSync(join(dir, 'calls.log'), `${JSON.stringify(args)}\n`);
const is = (/** @type {string[]} */ ...prefix) => prefix.every((p, k) => args[k] === p);
/** @param {string} name */
const flag = (name) => args[args.indexOf(name) + 1];
/** @param {string} name @param {unknown} fallback */
const load = (name, fallback) =>
  existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), 'utf8')) : fallback;
/** @param {string} name @param {unknown} value */
const save = (name, value) => writeFileSync(join(dir, name), JSON.stringify(value, null, 2));
/** @param {string} text */
const fail = (text) => {
  process.stderr.write(`${text}\n`);
  process.exit(1);
};

if (is('api')) {
  const answer = load('api.json', {})[args[1]];
  if (answer === undefined) fail('gh: Not Found (HTTP 404)');
  process.stdout.write(JSON.stringify(answer));
} else if (is('repo', 'view') && existsSync(join(dir, 'repo.json'))) {
  process.stdout.write(JSON.stringify(load('repo.json', null)));
} else if (is('release', 'list')) {
  process.stdout.write(JSON.stringify(load('releases.json', [])));
} else if (is('issue', 'list')) {
  /** @type {{ number: number, url: string, body: string, labels: string[], state: string }[]} */
  const issues = load('issues.json', []);
  const label = flag('--label');
  const state = flag('--state');
  const shown = issues.filter(
    (i) => (!label || i.labels.includes(label)) && (state === 'all' || i.state === state),
  );
  process.stdout.write(
    JSON.stringify(
      shown.map(({ labels, ...rest }) => ({ ...rest, labels: labels.map((name) => ({ name })) })),
    ),
  );
} else if (is('issue', 'create')) {
  const count = load('create-count.json', 0) + 1;
  save('create-count.json', count);
  if (String(count) === process.env.GH_STUB_FAIL_CREATE_AT) fail('HTTP 502: Bad Gateway');
  const issues = load('issues.json', []);
  const number = 100 + issues.length + 1;
  const url = `https://github.com/tester/demo-app/issues/${number}`;
  const labels = args.flatMap((a, k) => (args[k - 1] === '--label' ? [a] : []));
  const body = readFileSync(0, 'utf8');
  issues.push({ number, url, body, labels, state: 'open', title: flag('--title') });
  save('issues.json', issues);
  process.stdout.write(`Creating issue in tester/demo-app\n\n${url}\n`);
} else if (is('issue', 'view')) {
  /** @type {any} */
  const found = load('issues.json', []).find(
    (/** @type {any} */ i) => String(i.number) === args[2],
  );
  // What someone else did between the list and this read.
  const later = load('issue-later.json', {});
  const { labels, ...rest } = { ...found, ...later };
  process.stdout.write(
    JSON.stringify({ ...rest, labels: labels.map((/** @type {string} */ name) => ({ name })) }),
  );
} else if (is('issue', 'edit')) {
  /** @type {{ number: number, labels: string[], title?: string, body?: string }[]} */
  const issues = load('issues.json', []);
  const target = issues.find((i) => String(i.number) === args[2]);
  if (!target) fail(`no issue ${args[2]}`);
  else {
    const all = (/** @type {string} */ name) => args.filter((_, k) => args[k - 1] === name);
    const [remove, add] = [all('--remove-label'), all('--add-label')];
    target.labels = [...target.labels.filter((l) => !remove.includes(l)), ...add];
    if (args.includes('--title')) target.title = flag('--title');
    if (args.includes('--body-file')) target.body = readFileSync(0, 'utf8');
    save('issues.json', issues);
    // As a change of the text that worked before one of the labels that didn't.
    if (process.env.GH_STUB_FAIL_EDIT) fail('HTTP 502: Bad Gateway');
  }
} else if (is('pr', 'view')) {
  /** @type {unknown[]} */
  const sequence = load('pr-sequence.json', []);
  const read = load('pr-reads.json', 0);
  save('pr-reads.json', read + 1);
  const next = sequence[Math.min(read, sequence.length - 1)];
  if (next === 'FAIL' || next === undefined) fail('error connecting to api.github.com');
  process.stdout.write(JSON.stringify(next));
} else if (is('event', 'listen')) {
  const mode = process.env.GH_STUB_LISTEN ?? 'event';
  if (mode === 'unsupported') fail(`unknown command "event" for "gh"`);
  if (mode === 'broken') fail('error connecting to api.github.com');
  if (mode === 'timeout') process.exit(8);
  process.stdout.write('{"type":"com.github.pull_request.state.changed.v1","data":{}}\n');
} else {
  fail(`gh stub: no answer for ${args.join(' ')}`);
}

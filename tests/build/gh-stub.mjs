// @ts-check
// A gh stand-in for the Build tests (FACTORY_GH_BIN). State lives in GH_STUB_DIR:
//   calls.log   every call, one JSON array per line, with its stdin after a tab when it had one
//   state.json  { issues: [{number, title, state, labels: [name], body, createdAt, comments: [{body}]}],
//                 prs: [{number, state, isDraft, baseRefName, headRefName, title, labels, body}],
//                 refuse: a command that fails, such as 'pr ready',
//                 api: what `gh api <path>` returns, by path (any other is a 404),
//                 releases: [{tagName, isDraft, publishedAt}],
//                 runs: [{workflow, branch, databaseId, headSha, status, conclusion, url}] }
// Anything else fails, as gh would for something it can't do.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.GH_STUB_DIR ?? '.';
const args = process.argv.slice(2);
const stdin = args.includes('-') ? readFileSync(0, 'utf8') : '';
appendFileSync(
  join(dir, 'calls.log'),
  `${JSON.stringify(args)}${stdin ? `\t${JSON.stringify(stdin)}` : ''}\n`,
);
const is = (/** @type {string[]} */ ...prefix) => prefix.every((p, k) => args[k] === p);
/** @param {string} name */
const flags = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1] ?? ''] : []));
const path = join(dir, 'state.json');
/** @type {{ issues: any[], prs: any[], api?: Record<string, unknown>, releases?: any[], runs?: any[], refuse?: string }} */
const state = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { issues: [], prs: [] };
const save = () => writeFileSync(path, JSON.stringify(state, null, 2));
/** @param {unknown} value */
const print = (value) => process.stdout.write(JSON.stringify(value));
/** @param {string} text */
const fail = (text) => {
  process.stderr.write(`${text}\n`);
  process.exit(1);
};
const number = Number(args[2]);
const issue = state.issues.find((i) => i.number === number);
const pr = state.prs.find((p) => p.number === number);

if (state.refuse === args.slice(0, 2).join(' ')) fail('refused');
if (is('issue', 'view')) {
  if (!issue) fail(`GraphQL: Could not resolve to an issue with the number of ${number}.`);
  print({
    labels: issue.labels.map((/** @type {string} */ name) => ({ name })),
    comments: issue.comments ?? [],
  });
} else if (is('issue', 'edit')) {
  if (!issue) fail('no such issue');
  issue.labels = [...new Set([...issue.labels, ...flags('--add-label')])].filter(
    (/** @type {string} */ l) => !flags('--remove-label').includes(l),
  );
  save();
} else if (is('issue', 'comment')) {
  if (!issue) fail('no such issue');
  issue.comments = [...(issue.comments ?? []), { body: stdin }];
  save();
} else if (is('pr', 'view')) {
  if (!pr) fail(`GraphQL: Could not resolve to a PullRequest with the number of ${number}.`);
  print({
    number: pr.number,
    baseRefName: pr.baseRefName,
    state: pr.state,
    isDraft: pr.isDraft ?? false,
    body: pr.body ?? '',
    mergeCommit: pr.mergeCommit ?? null,
    mergedAt: pr.mergedAt ?? null,
  });
} else if (is('pr', 'ready') && args.includes('--undo')) {
  if (!pr) fail('no such PR');
  pr.isDraft = true;
  save();
} else if (is('pr', 'comment')) {
  if (!pr) fail('no such PR');
  pr.comments = [...(pr.comments ?? []), { body: stdin }];
  save();
} else if (is('issue', 'list')) {
  const wanted = flags('--label');
  const which = flags('--state')[0] ?? 'open';
  print(
    state.issues
      .filter((i) => wanted.every((l) => i.labels.includes(l)))
      .filter((i) => which === 'all' || (i.state ?? 'open') === which)
      .map((i) => ({
        number: i.number,
        title: i.title ?? '',
        url: `https://github.com/o/r/issues/${i.number}`,
        body: i.body ?? '',
        createdAt: i.createdAt ?? '2026-12-16T10:00:00Z',
        closedAt: i.closedAt ?? null,
        stateReason: i.stateReason ?? null,
        labels: i.labels.map((/** @type {string} */ name) => ({ name })),
      })),
  );
} else if (is('api', '-X') && args[2] === 'PATCH' && args.includes('state=closed')) {
  const closed = state.prs.find((p) => args[3] === `repos/o/r/pulls/${p.number}`);
  if (!closed) fail('gh: Not Found (HTTP 404)');
  closed.state = 'CLOSED';
  save();
} else if (is('api')) {
  if (!state.api || !(args[1] in state.api)) fail('gh: Not Found (HTTP 404)');
  print(state.api?.[args[1]]);
} else if (is('release', 'list')) {
  print(state.releases ?? []);
} else if (is('run', 'list')) {
  const workflow = flags('--workflow')[0];
  const branch = flags('--branch')[0];
  print(
    (state.runs ?? [])
      .filter(
        (/** @type {any} */ r) =>
          (!workflow || r.workflow === workflow) && (!branch || r.branch === branch),
      )
      .map((/** @type {any} */ r) => ({ ...r, workflow: undefined, branch: undefined })),
  );
} else if (is('release', 'view')) {
  const release = (state.releases ?? []).find((/** @type {any} */ r) => r.tagName === args[2]);
  if (!release) fail('release not found');
  print(release);
} else if (is('pr', 'list')) {
  const base = flags('--base')[0];
  const head = flags('--head')[0];
  print(
    state.prs
      .filter((p) => (!base || p.baseRefName === base) && (!head || p.headRefName === head))
      .filter((p) => flags('--label').every((l) => (p.labels ?? []).includes(l)))
      .filter((p) => {
        const wanted = flags('--state')[0] ?? 'open';
        return wanted === 'all' || p.state === wanted.toUpperCase();
      })
      .map((p) => ({
        number: p.number,
        url: `https://github.com/o/r/pull/${p.number}`,
        createdAt: p.createdAt,
        mergedAt: p.mergedAt,
      })),
  );
} else if (is('pr', 'create')) {
  const next =
    Math.max(0, ...state.issues.map((i) => i.number), ...state.prs.map((p) => p.number)) + 1;
  state.prs.push({
    number: next,
    state: 'OPEN',
    title: flags('--title')[0],
    baseRefName: flags('--base')[0],
    headRefName: flags('--head')[0],
    labels: flags('--label'),
    body: stdin,
  });
  save();
  process.stdout.write(`https://github.com/o/r/pull/${next}\n`);
} else if (is('pr', 'edit')) {
  if (!pr) fail('no such PR');
  pr.title = flags('--title')[0] ?? pr.title;
  pr.labels = [...new Set([...(pr.labels ?? []), ...flags('--add-label')])];
  if (args.includes('--body-file')) pr.body = stdin;
  save();
} else if (is('issue', 'create')) {
  const next =
    Math.max(0, ...state.issues.map((i) => i.number), ...state.prs.map((p) => p.number)) + 1;
  state.issues.push({
    number: next,
    title: flags('--title')[0],
    state: 'open',
    labels: flags('--label'),
    body: stdin,
    comments: [],
  });
  save();
  process.stdout.write(`https://github.com/o/r/issues/${next}\n`);
} else {
  fail(`gh stub: unsupported command: ${args.join(' ')}`);
}

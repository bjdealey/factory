// @ts-check
// Stands in for `gh` in tests. FACTORY_GH_BIN points here and FACTORY_GH_FIXTURES at a folder
// of recorded JSON. It answers only the read-only calls `ledger rebuild`, `status` and `doctor`
// make, logs each call to FACTORY_GH_LOG if set, and fails like an offline gh when
// FACTORY_GH_OFFLINE=1. FACTORY_GH_COMMENTS names a JSON file with a PR's comments, which it can
// also add to (as FACTORY_GH_ASSOCIATION, or the owner) and edit, unless FACTORY_GH_READ_ONLY=1. `auth status` succeeds unless FACTORY_GH_SIGNED_OUT=1.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (process.env.FACTORY_GH_LOG) {
  appendFileSync(process.env.FACTORY_GH_LOG, `${JSON.stringify(args)}\n`);
}
if (process.env.FACTORY_GH_OFFLINE === '1') {
  process.stderr.write('error connecting to api.github.com\ncheck your internet connection\n');
  process.exit(1);
}

if (args[0] === 'auth' && args[1] === 'status') {
  if (process.env.FACTORY_GH_SIGNED_OUT === '1') {
    process.stderr.write(
      'You are not logged into any GitHub hosts. To log in, run: gh auth login\n',
    );
    process.exit(1);
  }
  process.stdout.write('github.com\n  Logged in to github.com account octo (keyring)\n');
  process.exit(0);
}

const commentsFile = process.env.FACTORY_GH_COMMENTS;
/** @returns {any[]} */
const comments = () =>
  commentsFile && existsSync(commentsFile) ? JSON.parse(readFileSync(commentsFile, 'utf8')) : [];
if (args[0] === 'api' && /\/issues\/\d+\/comments\?/.test(args[1])) {
  const page = Number(/&page=(\d+)/.exec(args[1])?.[1]);
  process.stdout.write(JSON.stringify(comments().slice((page - 1) * 100, page * 100)));
  process.exit(0);
}
const edited = args[0] === 'api' && /\/issues\/comments\/(\d+)$/.exec(args[3])?.[1];
if (commentsFile && (edited || (args[0] === 'pr' && args[1] === 'comment'))) {
  if (process.env.FACTORY_GH_READ_ONLY === '1') {
    process.stderr.write('HTTP 403: Resource not accessible\n');
    process.exit(1);
  }
  const all = comments();
  const now = process.env.FACTORY_NOW ?? '';
  const input = readFileSync(0, 'utf8');
  if (edited) {
    const target = all.find((c) => c.id === Number(edited));
    Object.assign(target, { body: JSON.parse(input).body, updated_at: now });
  } else {
    const id = 9000 + all.length;
    const html_url = `https://github.com/octo/demo/pull/${args[2]}#issuecomment-${id}`;
    const at = { created_at: now, updated_at: now };
    const author_association = process.env.FACTORY_GH_ASSOCIATION ?? 'OWNER';
    all.push({ ...{ id, html_url, ...at }, body: input, author_association });
    process.stdout.write(`${html_url}\n`);
  }
  writeFileSync(commentsFile, JSON.stringify(all));
  process.exit(0);
}

// A merged spec PR from before 0.11.0, which brought in no approval file.
if (args[0] === 'pr' && args[1] === 'view') {
  const view = { state: 'MERGED', baseRefName: 'main', mergeCommit: { oid: 'abc' } };
  process.stdout.write(JSON.stringify(view));
  process.exit(0);
}
if (args[0] === 'api' && /\/pulls\/\d+\/files\?/.test(args[1])) {
  process.stdout.write('[]');
  process.exit(0);
}
// Nor is it a repo that the factory was added to.
if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+$/.test(args[1])) {
  process.stdout.write('{}');
  process.exit(0);
}
if (args[0] === 'api' && /\/contents\/(?:spec\/cycles|\.factory\/product\.json)\?/.test(args[1])) {
  process.stderr.write('gh: Not Found (HTTP 404)\n');
  process.exit(1);
}

const label = args.includes('--label') ? args[args.indexOf('--label') + 1] : undefined;
/** @type {Record<string, string | undefined>} */
const files = {
  'repo view': 'repo.json',
  'issue list': label === undefined ? 'issues-open.json' : 'issues.json',
  'release list': 'releases.json',
  'pr list':
    label === 'factory:spec'
      ? 'pr-spec.json'
      : label === 'factory:release'
        ? 'pr-release.json'
        : label === undefined
          ? 'pr-open.json'
          : undefined,
};
const file = files[`${args[0]} ${args[1]}`];
if (!file) {
  process.stderr.write(`stub gh: no fixture for: gh ${args.join(' ')}\n`);
  process.exit(1);
}
const path = join(process.env.FACTORY_GH_FIXTURES ?? '', file);
process.stdout.write(existsSync(path) ? readFileSync(path, 'utf8') : '[]');

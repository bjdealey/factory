// @ts-check
// Stands in for `gh` in the guard tests (FACTORY_GH_BIN points here). It answers only the two
// lookups the guard makes, from the tables below, and fails like gh for anything else.
//   gh api repos/<owner>/<repo>/pulls/<n> --jq .base.ref   ({owner}/{repo} need a checkout)
//   gh pr view [<selector>] … --json baseRefName --jq .baseRefName
// GH_STUB_NO_GRAPHQL=1 refuses gh pr view the way a cloud session does.
//   gh run view <id> … --json workflowName,path --jq …
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** @type {Record<string, string>} PR selector → base branch */
const PRS = {
  5: 'main',
  41: 'main',
  'https://github.com/o/r/pull/9': 'main',
  7: 'develop',
  8: 'develop',
  12: 'develop',
  'feat/12-thing': 'develop',
};
/** @type {Record<string, string>} run id → workflow name and file */
const RUNS = {
  100: 'release .github/workflows/release.yml',
  101: 'ci .github/workflows/ci.yml',
};

const args = process.argv.slice(2);
const selector = args[2] && !args[2].startsWith('-') ? args[2] : '';

/** @param {string} message */
function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

/** Like gh, needs a repo: from --repo, or a git checkout around the current folder. */
function inRepo() {
  if (args.includes('--repo') || args.includes('-R')) return true;
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true;
    if (dirname(dir) === dir) return false;
  }
}

const rest =
  args[0] === 'api' ? /^repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(args[1] ?? '') : null;

if (rest && rest[1] === '{owner}' && !inRepo()) {
  fail('failed to run git: fatal: not a git repository (or any of the parent directories): .git');
} else if (rest) {
  const [, owner, repo, n] = rest;
  const base =
    PRS[n] ??
    PRS[
      `https://github.com/${owner === '{owner}' ? 'o' : owner}/${repo === '{repo}' ? 'r' : repo}/pull/${n}`
    ];
  if (base) process.stdout.write(`${base}\n`);
  else fail(`HTTP 404: Not Found (https://api.github.com/${args[1]})`);
} else if (!inRepo()) {
  fail('failed to run git: fatal: not a git repository (or any of the parent directories): .git');
} else if (args[0] === 'pr' && args[1] === 'view' && process.env.GH_STUB_NO_GRAPHQL) {
  fail(
    'HTTP 403: GitHub GraphQL is not available from Claude Code sessions; use the REST API (gh api repos/{owner}/{repo}/...).',
  );
} else if (args[0] === 'pr' && args[1] === 'view') {
  // With no selector gh uses the current branch's PR: in the repo on release/v1 that targets main.
  const base = selector
    ? PRS[selector]
    : basename(process.cwd()) === 'repo-release'
      ? 'main'
      : 'develop';
  if (base) process.stdout.write(`${base}\n`);
  else
    fail(
      `GraphQL: Could not resolve to a PullRequest with the number of ${selector}. (repository.pullRequest)`,
    );
} else if (args[0] === 'run' && args[1] === 'view') {
  const run = RUNS[selector];
  if (run) process.stdout.write(`${run}\n`);
  else fail(`HTTP 404: Not Found (https://api.github.com/repos/o/r/actions/runs/${selector})`);
} else {
  fail(`stub gh: no answer for: gh ${args.join(' ')}`);
}

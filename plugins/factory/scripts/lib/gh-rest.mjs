// @ts-check
// GitHub in a cloud session. There, GitHub answers `gh api` (REST) but not `gh pr view`,
// `gh issue list` and the like, which use GraphQL. This file takes the arguments a script gives
// `gh`, asks REST, and returns what `gh` would have printed (docs/adr/0003-rest-in-one-place.md).
// Only gh.mjs uses it. What it can't answer in full, it refuses by name.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sleepSync } from './sleep.mjs';

/** `gh` failed or returned something unusable: offline, signed out, or no access (exit 4). */
export class GitHubUnavailableError extends Error {}

/** A command, flag or field that has no REST form here. The message names it. */
export class UnsupportedGhError extends GitHubUnavailableError {}

/** The cloud session's own proxy refused the read. It says nothing about whether the thing exists. */
export class NotReadableHereError extends GitHubUnavailableError {}

/**
 * Runs the real `gh`, with text on its stdin if given, and returns its output, or throws with
 * `stderr`. `wait` lifts the usual time limit.
 * @typedef {(args: string[], input?: string, wait?: boolean) => string} RunGh
 */
/** @typedef {{ run: RunGh, cwd: string, env: NodeJS.ProcessEnv, input?: string }} Context */
/** @typedef {(method: string, path: string, body?: object) => any} Send */
/** @typedef {(path: string) => any} Get */

/**
 * Whether GitHub commands go through REST: in a cloud session, unless FACTORY_GH_REST says
 * otherwise. A test's stand-in for gh (FACTORY_GH_BIN) answers for itself unless told so.
 * @param {NodeJS.ProcessEnv} env
 */
export function usesRest(env) {
  if (env.FACTORY_GH_REST) return env.FACTORY_GH_REST === '1';
  return env.CLAUDE_CODE_REMOTE === 'true' && !env.FACTORY_GH_BIN;
}

// These already use REST, or work through the proxy as they are.
const PASS_THROUGH = new Set(['run list', 'run view', 'run watch', 'run download', 'pr diff']);
// bootstrap makes new products from the owner's computer.
const NEEDS_COMPUTER = new Set(['repo create']);

/**
 * What `gh <args>` prints, from REST.
 * @param {string[]} args
 * @param {Context} context
 * @returns {string}
 */
export function restGh(args, context) {
  const name = args[0] === 'api' ? 'api' : args.slice(0, 2).join(' ');
  /** @type {RunGh} */
  const run = (a, input, wait) => {
    try {
      return context.run(a, input, wait);
    } catch (err) {
      if (isProxyRefusal(err)) {
        throw new NotReadableHereError(`GitHub refuses \`gh ${name}\` to a cloud session`);
      }
      throw err;
    }
  };
  if (name === 'api') return run(args, context.input);
  if (PASS_THROUGH.has(name)) return run(args, undefined, /^run (?:watch|download)$/.test(name));
  if (NEEDS_COMPUTER.has(name)) {
    throw new UnsupportedGhError(`\`gh ${name}\` needs your own computer, not a cloud session`);
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) throw unsupported(`\`gh ${name}\``);

  const { options, words } = parse(name, args.slice(2), command);
  if (options.json && options.watch) throw unsupported(`\`gh ${name}\` with --json and --watch`);
  if (words.length > (command.words ?? 0)) throw unsupported(`\`gh ${name} ${words.join(' ')}\``);
  /** @type {Get} */
  const get = (path) => {
    const text = run(['api', path]);
    try {
      return JSON.parse(text);
    } catch {
      throw new GitHubUnavailableError(`\`gh ${name}\` failed: ${path} didn't return JSON`);
    }
  };
  if (name === 'repo view' && words[0]) options.repo = [words[0]];
  // These two are about the account, not a repo, so they work in any folder.
  const anywhere = name === 'auth status' || name === 'event listen';
  const base = anywhere ? '' : `repos/${repoOf(options, words, context)}`;
  // With --json, `pr checks` reads like the others.
  if (command.text && !(command.read && options.json)) {
    /** @type {Send} */
    const send = (method, path, body) => {
      const call = ['api', '-X', method, path, ...(body ? ['--input', '-'] : [])];
      try {
        const text = run(call, body && JSON.stringify(body));
        return text.trim() ? JSON.parse(text) : null;
      } catch (err) {
        // GitHub's reason for refusing a change is on the lines after the first.
        if (err instanceof GitHubUnavailableError) throw err;
        throw Object.assign(new Error('refused'), { stderr: reasonOf(err) });
      }
    };
    const { cwd, input } = context;
    return command.text({ get, send, base, words, options, name, cwd, input });
  }

  if (!options.json && command.plain) {
    return command.plain(command.read?.({ get, base, words, options, fields: [] }), {
      ...{ get, base, options },
    });
  }
  const fields = options.json?.flatMap((f) => f.split(',')).filter(Boolean) ?? [];
  if (fields.length === 0) throw unsupported(`\`gh ${name}\` without --json`);
  for (const field of fields) {
    if (!Object.hasOwn(command.fields ?? {}, field)) {
      throw unsupported(`the field \`${field}\` of \`gh ${name}\``);
    }
  }
  const value = command.read?.({ get, base, words, options, fields });
  /** @param {any} raw */
  const pick = (raw) =>
    Object.fromEntries(fields.map((f) => [f, (command.fields ?? {})[f](raw, { get, base })]));
  return print(Array.isArray(value) ? value.map(pick) : pick(value), options.jq?.at(-1), name);
}

/** @param {string} what */
const unsupported = (what) =>
  new UnsupportedGhError(`${what} has no form that works in a cloud session`);

/**
 * True when the session's proxy refused the call, not GitHub. GitHub has 403s of its own, which
 * mean something else, so only the proxy's own words count.
 * @param {unknown} err
 */
function isProxyRefusal(err) {
  const failure = /** @type {{ stdout?: string | Buffer, stderr?: string | Buffer }} */ (err);
  const text = `${failure?.stderr ?? ''}\n${failure?.stdout ?? ''}`;
  return (
    /HTTP 403/.test(text) &&
    /not permitted through this proxy|not enabled for this session|not available from Claude Code sessions|sessions are bound to their configured repositories/.test(
      text,
    )
  );
}

// ---- Arguments

/** @type {Record<string, string>} */
const SHORT = {
  ...{ R: 'repo', L: 'limit', s: 'state', l: 'label', B: 'base', H: 'head', q: 'jq' },
  ...{ t: 'title', b: 'body', F: 'body-file', d: 'draft', c: 'comment', i: 'interval' },
};
const COMMON = ['repo', 'json', 'jq'];

/**
 * A flag the command doesn't list is refused rather than ignored.
 * @param {string} name @param {string[]} args @param {Command} command
 */
function parse(name, args, { flags = [], switches = [], short: own = {} }) {
  /** @type {Record<string, string[] | undefined>} */
  const options = {};
  /** @type {string[]} */
  const words = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-') || arg === '-') {
      words.push(arg);
      continue;
    }
    const [, long, short, inline] = /^(?:--([a-z-]+)|-([A-Za-z]))(?:=([\s\S]*))?$/.exec(arg) ?? [];
    const flag = long ?? own[short] ?? SHORT[short];
    if (switches.includes(flag) && inline === undefined) {
      options[flag] = ['true'];
      continue;
    }
    if (!flag || ![...COMMON, ...flags].includes(flag)) {
      throw unsupported(`the flag \`${arg.split('=')[0]}\` of \`gh ${name}\``);
    }
    const value = inline ?? args[(i += 1)];
    if (value === undefined) {
      throw new GitHubUnavailableError(`\`gh ${name}\` failed: --${flag} needs a value`);
    }
    (options[flag] ??= []).push(value);
  }
  return { options, words };
}

const REPO = /^(?:https:\/\/github\.com\/|github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;
const NUMBER = /^#?(\d+)$|^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)\/?$/;

/**
 * The repo a command is about: a URL it was given, --repo, GH_REPO, then the checkout's origin.
 * @param {Record<string, string[] | undefined>} options @param {string[]} words
 * @param {Context} context
 */
function repoOf(options, words, { cwd, env }) {
  const fromUrl = NUMBER.exec(words[0] ?? '')?.[2];
  if (fromUrl) return fromUrl;
  const given = options.repo?.at(-1) ?? env.GH_REPO;
  if (given) {
    const repo = REPO.exec(given)?.[1];
    if (repo) return repo;
    throw new GitHubUnavailableError(`"${given}" isn't a GitHub repo: expected owner/name`);
  }
  return originRepo(cwd, env);
}

/**
 * The GitHub repo (owner/name) that `origin` is. gh itself may take another remote, such as `upstream`.
 * @param {string | undefined} cwd
 * @param {NodeJS.ProcessEnv} env
 */
export function originRepo(cwd, env) {
  let url;
  try {
    url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new GitHubUnavailableError('no GitHub repo: this folder has no git remote called origin');
  }
  // https and ssh forms, and the local proxy address some sessions clone from.
  const repo = /[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1];
  if (!repo) throw new GitHubUnavailableError("the git remote origin isn't a GitHub repo");
  return repo;
}

/** @param {string[]} words @param {string} name */
function numberOf(words, name) {
  const match = NUMBER.exec(words[0] ?? '');
  if (!match) throw unsupported(`\`gh ${name}\` without a number`);
  return Number(match[1] ?? match[3]);
}

/** @param {Record<string, string[] | undefined>} options */
function limitOf(options) {
  const text = options.limit?.at(-1) ?? '30';
  if (!/^[1-9]\d*$/.test(text)) throw new GitHubUnavailableError(`invalid limit: ${text}`);
  return Number(text);
}

/** @param {Record<string, string[] | undefined>} options @param {string[]} allowed */
function wantedState(options, allowed) {
  const state = (options.state?.at(-1) ?? 'open').toLowerCase();
  if (!allowed.includes(state)) throw unsupported(`--state ${state}`);
  return state;
}

/** @param {Record<string, string[] | undefined>} options */
const labelsOf = (options) => (options.label ?? []).flatMap((l) => l.split(',')).filter(Boolean);

// ---- Pages

const PER_PAGE = 100;

/**
 * Items of a REST list that is a plain array, page by page, until there are `limit` that pass
 * `keep`. A page that can't be read throws, so a list is never cut short without saying so.
 * @param {Get} get @param {string} path @param {number} [limit] @param {(item: any) => boolean} [keep]
 * @returns {any[]}
 */
function list(get, path, limit = Infinity, keep = () => true) {
  /** @type {Map<unknown, any>} */
  const found = new Map();
  for (let page = 1; ; page += 1) {
    const items = get(`${path}${path.includes('?') ? '&' : '?'}per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(items)) throw new GitHubUnavailableError(`${path} isn't a list`);
    for (const item of items) {
      // Something created while reading moves the last item of a page to the next one.
      if (keep(item)) found.set(item.id ?? item.filename, item);
      if (found.size >= limit) return [...found.values()];
    }
    if (items.length < PER_PAGE) return [...found.values()];
  }
}

/**
 * All items of a REST list that comes as `{total_count, <key>: [...]}`. Some of these have
 * smaller pages than asked for, so the count decides when it's complete.
 * @param {Get} get @param {string} path @param {string} key
 * @returns {any[]}
 */
function counted(get, path, key) {
  /** @type {any[]} */
  const found = [];
  for (let page = 1; ; page += 1) {
    const body = get(`${path}${path.includes('?') ? '&' : '?'}per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(body?.[key]) || typeof body.total_count !== 'number') {
      throw new GitHubUnavailableError(`${path} has no list of ${key}`);
    }
    found.push(...body[key]);
    if (found.length >= body.total_count) return found;
    if (body[key].length === 0) {
      throw new GitHubUnavailableError(
        `${path} returned ${found.length} of ${body.total_count} ${key}`,
      );
    }
  }
}

// ---- Shapes, as `gh --json` prints them

/** @param {any} raw */
const labels = (raw) =>
  raw.labels.map((/** @type {any} */ l) => ({
    id: l.node_id,
    name: l.name,
    description: l.description ?? '',
    color: l.color,
  }));

/** gh names a bot without the "[bot]" REST adds. @param {any} user */
const author = (user) => ({ login: (user?.login ?? 'ghost').replace(/\[bot\]$/, '') });

/** @param {any} pr */
const prState = (pr) => (pr.merged_at ? 'MERGED' : pr.state.toUpperCase());

/** @typedef {(raw: any, context: { get: Get, base: string }) => any} Field */

/** @type {Record<string, Field>} */
const SHARED_FIELDS = {
  id: (i) => i.node_id,
  number: (i) => i.number,
  title: (i) => i.title,
  body: (i) => i.body ?? '',
  url: (i) => i.html_url,
  labels,
  createdAt: (i) => i.created_at,
  updatedAt: (i) => i.updated_at,
  closedAt: (i) => i.closed_at,
  closed: (i) => i.state === 'closed',
};

/** @type {Record<string, Field>} */
const comments = {
  comments: (i, { get, base }) =>
    list(get, `${base}/issues/${i.number}/comments`).map((c) => ({
      id: c.node_id,
      author: author(c.user),
      authorAssociation: c.author_association,
      body: c.body ?? '',
      createdAt: c.created_at,
      isMinimized: Boolean(c.minimized),
      url: c.html_url,
    })),
};

/** @type {Record<string, Field>} */
const ISSUE_LIST = {
  ...SHARED_FIELDS,
  state: (i) => i.state.toUpperCase(),
  stateReason: (i) => (i.state_reason ?? '').toUpperCase(),
  closedByPullRequestsReferences: (i) => i.closedBy,
};

/** @type {Record<string, Field>} */
const PR_LIST = {
  ...SHARED_FIELDS,
  state: prState,
  isDraft: (p) => p.draft,
  mergedAt: (p) => p.merged_at,
  baseRefName: (p) => p.base.ref,
  baseRefOid: (p) => p.base.sha,
  headRefName: (p) => p.head.ref,
  headRefOid: (p) => p.head.sha,
  isCrossRepository: (p) => p.head.repo?.full_name !== p.base.repo.full_name,
  // Before a merge, REST gives a trial merge's commit here. gh gives null.
  mergeCommit: (p) => (p.merged_at ? { oid: p.merge_commit_sha } : null),
};

/** @type {Record<string, Field>} */
const PR_VIEW = {
  ...PR_LIST,
  ...comments,
  mergeable: (p) => (p.mergeable === null ? 'UNKNOWN' : p.mergeable ? 'MERGEABLE' : 'CONFLICTING'),
  additions: (p) => p.additions,
  deletions: (p) => p.deletions,
  changedFiles: (p) => p.changed_files,
  files: (p, { get, base }) => {
    const files = list(get, `${base}/pulls/${p.number}/files`);
    // GitHub lists at most 3,000 files.
    if (files.length < p.changed_files) {
      throw new GitHubUnavailableError(
        `PR #${p.number} changes ${p.changed_files} files, and GitHub listed ${files.length}`,
      );
    }
    return files.map((f) => ({ path: f.filename, additions: f.additions, deletions: f.deletions }));
  },
  reviews: (p, { get, base }) =>
    list(get, `${base}/pulls/${p.number}/reviews`).map((r) => ({
      id: r.node_id,
      author: author(r.user),
      authorAssociation: r.author_association,
      body: r.body ?? '',
      submittedAt: r.submitted_at ?? null,
      state: r.state,
      commit: { oid: r.commit_id ?? '' },
    })),
};

const RELEASE = {
  tagName: (/** @type {any} */ r) => r.tag_name,
  name: (/** @type {any} */ r) => r.name ?? '',
  isDraft: (/** @type {any} */ r) => r.draft,
  isPrerelease: (/** @type {any} */ r) => r.prerelease,
  createdAt: (/** @type {any} */ r) => r.created_at,
  publishedAt: (/** @type {any} */ r) => r.published_at,
};

const SETTING = {
  name: (/** @type {any} */ s) => s.name,
  updatedAt: (/** @type {any} */ s) => s.updated_at,
};

const CLOSING =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|([\w.-]+\/[\w.-]+)?#|GH-)(\d+)\b/gi;

/**
 * The issues of `repo` a PR body closes, read as GitHub does: not inside code or a comment.
 * @param {string | null} body @param {string} repo
 * @returns {Set<number>}
 */
export function closedIssues(body, repo) {
  const text = (body ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?(?:^ {0,3}\1|(?![\s\S]))/gm, ' ')
    // Code within a line of text ends with its paragraph.
    .replace(/(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?(?<!`)\1(?!`)/g, ' ')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  const numbers = new Set();
  for (const [, fromUrl, named, number] of text.matchAll(CLOSING)) {
    const about = fromUrl ?? named ?? repo;
    if (about.toLowerCase() === repo.toLowerCase()) numbers.add(Number(number));
  }
  return numbers;
}

/**
 * Adds to each issue the merged and open PRs that close it.
 * @param {any[]} issues @param {string[]} fields @param {Get} get @param {string} base
 */
function withClosingPrs(issues, fields, get, base) {
  if (!fields.includes('closedByPullRequestsReferences') || issues.length === 0) return issues;
  const repo = base.slice('repos/'.length);
  /** @type {Map<number, any[]>} */
  const closers = new Map();
  for (const pr of list(get, `${base}/pulls?state=all`)) {
    if (prState(pr) === 'CLOSED') continue;
    const home = pr.base.repo;
    for (const number of closedIssues(pr.body, repo)) {
      closers.set(number, [
        ...(closers.get(number) ?? []),
        {
          id: pr.node_id,
          number: pr.number,
          repository: {
            id: home.node_id,
            name: home.name,
            owner: { id: home.owner.node_id, login: home.owner.login },
          },
          url: pr.html_url,
        },
      ]);
    }
  }
  return issues.map((issue) => ({ ...issue, closedBy: closers.get(issue.number) ?? [] }));
}

// ---- What gh prints without --json, when its output isn't a terminal

/** @param {(string | number)[][]} rows */
const lines = (rows) => rows.map((row) => `${row.join('\t')}\n`).join('');

/** @param {any} raw */
const labelNames = (raw) => raw.labels.map((/** @type {any} */ l) => l.name).join(', ');

/** @param {any} pr */
const shownState = (pr) => (pr.draft && pr.state === 'open' ? 'DRAFT' : prState(pr));

/**
 * One issue or PR, or with --comments only what was said on it.
 * @param {any} item @param {Pick<Call, 'get' | 'base' | 'options'>} call
 */
function viewText(item, { get, base, options }) {
  const pr = item.head !== undefined;
  const reviews = pr
    ? list(get, `${base}/pulls/${item.number}/reviews`).filter((r) => r.state !== 'PENDING')
    : [];
  if (options.comments) return commentsText(item, reviews, { get, base });
  return `${lines([
    ['title:', item.title],
    ['state:', pr ? shownState(item) : item.state.toUpperCase()],
    ['author:', author(item.user).login],
    ['labels:', labelNames(item)],
    ...(pr ? [] : [['comments:', item.comments]]),
    ['assignees:', item.assignees.map((/** @type {any} */ a) => a.login).join(', ')],
    ...(pr ? [['reviewers:', reviewersOf(item, reviews)]] : []),
    ['milestone:', item.milestone?.title ?? ''],
    ['number:', item.number],
    ...(pr
      ? [
          ['url:', item.html_url],
          ['additions:', item.additions],
          ['deletions:', item.deletions],
        ]
      : []),
  ])}--\n${item.body ?? ''}\n`;
}

/** `CHANGES_REQUESTED` as gh prints it. @param {string} state */
const words = (state) => state.toLowerCase().replaceAll('_', ' ');

/**
 * What was said on an issue or PR, reviews included, oldest first. As in gh, a hidden comment
 * stays out, and so does a review that only holds comments on lines.
 * @param {any} item @param {any[]} reviews @param {Pick<Call, 'get' | 'base'>} call
 */
function commentsText(item, reviews, { get, base }) {
  const said = [
    ...list(get, `${base}/issues/${item.number}/comments`).map((c) => ({
      ...c,
      at: c.created_at,
      edited: c.updated_at !== c.created_at,
      status: 'none',
    })),
    ...reviews
      .filter((r) => r.state !== 'COMMENTED' || r.body)
      .map((r) => ({ ...r, at: r.submitted_at, edited: false, status: words(r.state) })),
  ];
  return said
    .filter((c) => !c.minimized)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map(
      (c) =>
        `${lines([
          ['author:', author(c.user).login],
          ['association:', c.author_association.toLowerCase()],
          ['edited:', String(c.edited)],
          ['status:', c.status],
        ])}--\n${c.body ?? ''}\n--\n`,
    )
    .join('');
}

/** Each reviewer with their newest answer, such as `ada (Changes requested)`. */
function reviewersOf(/** @type {any} */ pr, /** @type {any[]} */ reviews) {
  const states = new Map();
  for (const r of reviews) {
    const { login } = author(r.user);
    if (login !== author(pr.user).login) states.set(login, words(r.state));
  }
  for (const r of pr.requested_reviewers ?? []) states.set(author(r).login, 'requested');
  for (const t of pr.requested_teams ?? []) states.set(t.slug, 'requested');
  return [...states]
    .map(([name, state]) => `${name} (${state[0].toUpperCase()}${state.slice(1)})`)
    .join(', ');
}

// ---- A PR's checks

/** gh's own grouping of check states. @param {string} state */
function bucket(state) {
  if (state === 'SUCCESS') return 'pass';
  if (state === 'SKIPPED' || state === 'NEUTRAL') return 'skipping';
  if (['ERROR', 'FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED'].includes(state)) return 'fail';
  if (state === 'CANCELLED') return 'cancel';
  return 'pending';
}

/** @param {Get} get @param {string} base @param {number} number */
function checksOf(get, base, number) {
  const { head } = get(`${base}/pulls/${number}`);
  const checks = checksAt(get, base, head.sha);
  if (checks.length === 0) {
    throw Object.assign(new Error('no checks'), {
      stderr: `no checks reported on the '${head.ref}' branch`,
    });
  }
  return checks;
}

/**
 * The check runs and commit statuses on a commit. As in gh, when a workflow ran twice for one
 * event, or an app checked twice, only the newest round counts. With `every`, all rounds count,
 * and so does a workflow run that has no checks yet: two PRs can share a commit, and one's pass
 * mustn't hide the other's failure. With `newest`, only the newest run of each workflow counts for
 * each event and branch, whole, and it's in the list itself unless it has passed and has checks: its
 * next check may not be there yet, and a run can fail without a check that says so.
 * @param {Get} get @param {string} base  repos/<owner>/<name> @param {string} sha
 * @param {{ every?: boolean, newest?: boolean }} [options]
 * @returns {any[]}
 */
export function checksAt(get, base, sha, { every = false, newest: rounds = false } = {}) {
  const commit = `${base}/commits/${sha}`;
  const runs = counted(get, `${commit}/check-runs`, 'check_runs');
  const known = every || rounds || runs.length > 0;
  /** @type {any[]} */
  const workflowRuns = known
    ? counted(get, `${base}/actions/runs?head_sha=${sha}`, 'workflow_runs')
    : [];
  const suites = new Map(workflowRuns.map((w) => [w.check_suite_id, w]));
  // A run's own name is its title when the workflow sets run-name, so take the workflow's.
  const names = new Map(
    (workflowRuns.length > 0 ? counted(get, `${base}/actions/workflows`, 'workflows') : []).map(
      (w) => [w.id, w.name],
    ),
  );
  const nameOf = (/** @type {any} */ run) => names.get(run.workflow_id) ?? run.path;
  const stateOf = (/** @type {any} */ run) =>
    (run.status === 'completed' ? (run.conclusion ?? 'unknown') : run.status).toUpperCase();
  const checks = runs.map((run) => {
    const from = suites.get(run.check_suite?.id);
    return {
      name: run.name,
      state: stateOf(run),
      link: run.details_url || run.html_url,
      workflow: from ? nameOf(from) : '',
      event: from?.event ?? '',
      description: run.output?.title ?? '',
      startedAt: run.started_at,
      completedAt: run.completed_at,
      suite: run.check_suite?.id ?? 0,
      source: `${from ? `${from.workflow_id}/${from.event}` : `app ${run.app?.id}`}/${run.name}`,
    };
  });
  // This list holds the newest status of each context.
  const statuses = counted(get, `${commit}/status`, 'statuses').map((s) => ({
    name: s.context,
    state: s.state.toUpperCase(),
    link: s.target_url ?? '',
    workflow: '',
    event: '',
    description: s.description ?? '',
    startedAt: s.created_at,
    completedAt: null,
  }));
  if (every) {
    const started = new Set(checks.map((c) => c.suite));
    const waiting = workflowRuns
      .filter((w) => !started.has(w.check_suite_id))
      .map((w) => ({ name: `workflow ${nameOf(w)}`, state: stateOf(w), link: w.html_url ?? '' }));
    return [...checks, ...waiting, ...statuses];
  }
  if (rounds) {
    /** @type {Map<string, any>} */
    const last = new Map();
    for (const run of workflowRuns) {
      const round = JSON.stringify([run.workflow_id, run.event, run.head_branch]);
      if (run.id > (last.get(round)?.id ?? 0)) last.set(round, run);
    }
    const current = new Set([...last.values()].map((w) => w.check_suite_id));
    const started = new Set(checks.map((c) => c.suite));
    const judged = [...last.values()]
      .filter((w) => stateOf(w) !== 'SUCCESS' || !started.has(w.check_suite_id))
      .map((w) => ({
        ...{ name: `workflow ${nameOf(w)}`, state: stateOf(w), link: w.html_url ?? '' },
        event: w.event ?? '',
      }));
    // An app's checks belong to no workflow.
    const apps = checks.filter((c) => !suites.has(c.suite));
    return [
      ...checks.filter((c) => current.has(c.suite)),
      ...apps.filter((c) => !apps.some((o) => o.source === c.source && o.suite > c.suite)),
      ...judged,
      ...statuses,
    ];
  }
  /** @type {Map<string, number>} */
  const newest = new Map();
  for (const { source, suite } of checks) {
    newest.set(source, Math.max(suite, newest.get(source) ?? 0));
  }
  return [...checks.filter((c) => c.suite === newest.get(c.source)), ...statuses];
}

// ---- Commands

/**
 * What a writing or printing command gets.
 * @typedef {object} TextCall
 * @property {Get} get
 * @property {Send} send
 * @property {string} base
 * @property {string[]} words
 * @property {Record<string, string[] | undefined>} options
 * @property {string} name  such as "pr create"
 * @property {string} cwd
 * @property {string} [input]  what was on stdin
 */
/**
 * @typedef {object} Call
 * @property {Get} get
 * @property {string} base  repos/<owner>/<name>
 * @property {string[]} words
 * @property {Record<string, string[] | undefined>} options
 * @property {string[]} fields
 */
/**
 * `text` acts and prints for itself. `read` returns REST objects, which `fields` shapes.
 * @typedef {object} Command
 * @property {string[]} [flags]  flags with a value
 * @property {string[]} [switches]  flags without one
 * @property {Record<string, string>} [short]  short flags that mean something else here
 * @property {number} [words]
 * @property {Record<string, Field>} [fields]
 * @property {(call: Call) => any} [read]
 * @property {(value: any, call: Pick<Call, 'get' | 'base' | 'options'>) => string} [plain]
 *   what gh prints without --json, when its output isn't a terminal
 * @property {(call: TextCall) => string} [text]
 */

/** @param {unknown} err @param {number} status */
const failedWith = (err, status) =>
  String(/** @type {{ stderr?: string }} */ (err)?.stderr ?? '').includes(`HTTP ${status}`);

/** @param {unknown} err */
const reasonOf = (err) => {
  const failure = /** @type {{ stderr?: string, message?: string }} */ (err);
  return String(failure.stderr || failure.message)
    .trim()
    .replace(/\s*\n\s*/g, '; ');
};

/** The text of --body or --body-file, where "-" is stdin. @param {TextCall} call */
function bodyOf({ options, input, cwd }) {
  const file = options['body-file']?.at(-1);
  if (file === undefined) return options.body?.at(-1);
  if (file === '-') return input ?? '';
  try {
    return readFileSync(resolve(cwd, file), 'utf8');
  } catch (err) {
    throw new GitHubUnavailableError(`can't read ${file}: ${/** @type {Error} */ (err).message}`);
  }
}

/**
 * Fails, before anything changes, if the repo lacks one of these labels: REST would create it.
 * @param {TextCall} call @param {string[]} names
 */
function needLabels({ get, base, name }, names) {
  for (const label of names) {
    try {
      get(`${base}/labels/${encodeURIComponent(label)}`);
    } catch (err) {
      if (!failedWith(err, 404)) throw err;
      throw new GitHubUnavailableError(`\`gh ${name}\` failed: label '${label}' not found`);
    }
  }
}

/** `gh issue edit` and `gh pr edit`. @param {'issues' | 'pulls'} kind @returns {Command} */
const edit = (kind) => ({
  words: 1,
  flags: ['title', 'body', 'body-file', 'add-label', 'remove-label'],
  text: (call) => {
    const { get, send, base, words, options, name } = call;
    const number = numberOf(words, name);
    const split = (/** @type {string} */ flag) =>
      (options[flag] ?? []).flatMap((l) => l.split(',')).filter(Boolean);
    const [add, remove] = [split('add-label'), split('remove-label')];
    const [title, body] = [options.title?.at(-1), bodyOf(call)];
    const text = title !== undefined || body !== undefined;
    if (!text && add.length + remove.length === 0)
      throw unsupported(`\`gh ${name}\` without a change`);

    const item = get(`${base}/${kind}/${number}`);
    const has = new Set(item.labels.map((/** @type {any} */ l) => l.name.toLowerCase()));
    const on = (/** @type {string} */ label) => has.has(label.toLowerCase());
    needLabels(
      call,
      [...add, ...remove].filter((l) => !on(l)),
    );
    if (text) send('PATCH', `${base}/${kind}/${number}`, { title, body });
    if (add.some((l) => !on(l))) {
      send('POST', `${base}/issues/${number}/labels`, { labels: add });
    }
    for (const label of remove.filter(on)) {
      try {
        send('DELETE', `${base}/issues/${number}/labels/${encodeURIComponent(label)}`);
      } catch (err) {
        // Someone else took it off in the meantime.
        if (!failedWith(err, 404)) throw err;
      }
    }
    return `${item.html_url}\n`;
  },
});

/** `gh issue comment` and `gh pr comment`. @type {Command} */
const comment = {
  words: 1,
  flags: ['body', 'body-file'],
  text: (call) => {
    const { send, base, words, name } = call;
    const body = bodyOf(call);
    if (!body?.trim()) throw unsupported(`\`gh ${name}\` without a body`);
    return `${send('POST', `${base}/issues/${numberOf(words, name)}/comments`, { body }).html_url}\n`;
  },
};

/** @param {TextCall} call */
function newText(call) {
  const [title, body] = [call.options.title?.at(-1), bodyOf(call)];
  if (!title || body === undefined) {
    throw unsupported(`\`gh ${call.name}\` without a title and a body`);
  }
  return { title, body };
}

/** @param {string} cwd */
function currentBranch(cwd) {
  try {
    const args = ['symbolic-ref', '--quiet', '--short', 'HEAD'];
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new GitHubUnavailableError('no --head, and this folder is on no git branch');
  }
}

/** Such as 1m30s. @param {any} check */
function elapsed(check) {
  const seconds = Math.round((Date.parse(check.completedAt) - Date.parse(check.startedAt)) / 1000);
  if (!(seconds > 0)) return '0';
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return `${h ? `${h}h` : ''}${h || m ? `${m}m` : ''}${s}s`;
}

/** `gh pr checks` without --json. @param {TextCall} call */
function printChecks({ get, base, words, options, name }) {
  const number = numberOf(words, name);
  const seconds = Number(options.interval?.at(-1) ?? 10);
  if (!(seconds > 0)) throw new GitHubUnavailableError('--interval needs a number of seconds');
  for (;;) {
    const checks = checksOf(get, base, number).map((c) => ({ ...c, bucket: bucket(c.state) }));
    const any = (/** @type {string[]} */ ...buckets) =>
      checks.some((c) => buckets.includes(c.bucket));
    // gh doesn't count a cancelled check as failed. Here it does: a merge may follow.
    const failed = any('fail', 'cancel');
    if (options.watch && any('pending') && !(options['fail-fast'] && failed)) {
      sleepSync(seconds * 1000);
      continue;
    }
    const stdout = checks
      .map(
        (c) =>
          `${[c.name, c.bucket === 'cancel' ? 'fail' : c.bucket, elapsed(c), c.link, c.description].join('\t')}\n`,
      )
      .join('');
    if (!failed && !any('pending')) return stdout;
    // gh's exit codes: 1 when a check failed, 8 while one is pending.
    const message = failed ? 'some checks failed' : 'some checks are pending';
    throw Object.assign(new Error(message), { status: failed ? 1 : 8, stdout, stderr: '' });
  }
}

/** @type {Record<string, Command>} */
const WRITES = {
  'pr create': {
    flags: ['title', 'body', 'body-file', 'base', 'head', 'label'],
    switches: ['draft'],
    text: (call) => {
      const { get, send, base, options, name, cwd } = call;
      const text = newText(call);
      const head = options.head?.at(-1) ?? currentBranch(cwd);
      const labels = labelsOf(options);
      needLabels(call, labels);
      const into = options.base?.at(-1) ?? get(base).default_branch;
      const pr = send('POST', `${base}/pulls`, {
        ...{ ...text, head, base: into },
        draft: Boolean(options.draft),
      });
      if (labels.length > 0) {
        try {
          send('POST', `${base}/issues/${pr.number}/labels`, { labels });
        } catch (err) {
          throw new GitHubUnavailableError(
            `\`gh ${name}\` opened ${pr.html_url} but couldn't label it: ${reasonOf(err)}`,
          );
        }
      }
      return `${pr.html_url}\n`;
    },
  },
  'pr edit': edit('pulls'),
  'pr comment': comment,
  'pr ready': {
    words: 1,
    switches: ['undo'],
    text: ({ get, send, base, words, options, name }) => {
      const number = numberOf(words, name);
      const draft = Boolean(options.undo);
      const want = draft ? 'a draft' : 'ready for review';
      const pr = get(`${base}/pulls/${number}`);
      if (pr.state !== 'open') throw new GitHubUnavailableError(`PR #${number} isn't open`);
      if (pr.draft === draft) return '';
      // GitHub has no public REST call for this. The cloud session's own service does.
      const route = draft ? 'convert_to_draft' : 'ready_for_review';
      let why = 'GitHub still shows it as it was';
      try {
        send('POST', `${base}/pulls/${number}/ccr/${route}`);
      } catch (err) {
        why = reasonOf(err);
      }
      for (let tries = 0; tries < 3; tries += 1) {
        if (tries > 0) sleepSync(1000);
        if (get(`${base}/pulls/${number}`).draft === draft) return '';
      }
      throw new GitHubUnavailableError(`\`gh ${name}\` didn't make PR #${number} ${want}: ${why}`);
    },
  },
  'label create': {
    words: 1,
    flags: ['color', 'description'],
    switches: ['force'],
    text: ({ send, base, words, options, name }) => {
      const label = words[0];
      const color = options.color?.at(-1)?.replace(/^#/, '');
      const description = options.description?.at(-1);
      if (!label || !color) throw unsupported(`\`gh ${name}\` without a name and a --color`);
      try {
        send('POST', `${base}/labels`, { name: label, color, description });
      } catch (err) {
        // 422 is also what a colour that isn't one gets, and then the update fails too.
        if (!options.force || !failedWith(err, 422)) throw err;
        send('PATCH', `${base}/labels/${encodeURIComponent(label)}`, { color, description });
      }
      return '';
    },
  },
  'issue create': {
    flags: ['title', 'body', 'body-file', 'label'],
    text: (call) => {
      const { send, base, options, name } = call;
      const text = newText(call);
      const labels = labelsOf(options);
      needLabels(call, labels);
      const issue = send('POST', `${base}/issues`, { ...text, labels });
      // GitHub drops the labels, without an error, for someone who may not set them.
      const has = new Set(issue.labels.map((/** @type {any} */ l) => l.name.toLowerCase()));
      const missing = labels.filter((l) => !has.has(l.toLowerCase()));
      if (missing.length > 0) {
        throw new GitHubUnavailableError(
          `\`gh ${name}\` opened ${issue.html_url} without its labels: ${missing.join(', ')}`,
        );
      }
      return `${issue.html_url}\n`;
    },
  },
  'issue edit': edit('issues'),
  'issue comment': comment,
  'issue close': {
    words: 1,
    flags: ['reason', 'comment'],
    short: { r: 'reason' },
    text: ({ get, send, base, words, options, name }) => {
      const number = numberOf(words, name);
      const reason = (options.reason?.at(-1) ?? 'completed').replace(' ', '_');
      if (!['completed', 'not_planned'].includes(reason)) throw unsupported(`--reason ${reason}`);
      const path = `${base}/issues/${number}`;
      if (get(path).state === 'closed') return '';
      const body = options.comment?.at(-1);
      if (body) send('POST', `${path}/comments`, { body });
      send('PATCH', path, { state: 'closed', state_reason: reason });
      return '';
    },
  },
  'workflow run': {
    words: 1,
    flags: ['ref', 'raw-field'],
    short: { r: 'ref', f: 'raw-field' },
    text: ({ get, send, base, words, options }) => {
      const file = words[0] ?? '';
      if (!/^(?:[\w.-]+\.ya?ml|\d+)$/.test(file))
        throw unsupported('`gh workflow run` without a file name');
      const ref = options.ref?.at(-1) ?? get(base).default_branch;
      const inputs = Object.fromEntries(
        (options['raw-field'] ?? []).map((field) => {
          const at = field.indexOf('=');
          if (at < 1) throw new GitHubUnavailableError(`-f ${field} isn't name=value`);
          return [field.slice(0, at), field.slice(at + 1)];
        }),
      );
      send('POST', `${base}/actions/workflows/${file}/dispatches`, { ref, inputs });
      return '';
    },
  },
  'event listen': {
    flags: ['resource', 'event', 'timeout'],
    text: () => {
      // As a gh without the command answers, so wait-pr.mjs polls.
      const stderr = 'unknown command "event" for "gh"';
      throw Object.assign(new Error(stderr), { status: 1, stderr });
    },
  },
  'auth status': {
    flags: ['hostname'],
    // `gh auth status` calls a working cloud token invalid. A read that works proves it.
    text: ({ get }) => {
      get('user');
      return 'signed in\n';
    },
  },
};

/** @type {Record<string, Command>} */
const COMMANDS = {
  ...WRITES,
  'pr view': {
    words: 1,
    switches: ['comments'],
    plain: viewText,
    fields: PR_VIEW,
    read: ({ get, base, words }) => get(`${base}/pulls/${numberOf(words, 'pr view')}`),
  },
  'pr list': {
    flags: ['state', 'label', 'base', 'head', 'limit'],
    plain: (prs) =>
      lines(
        prs.map((/** @type {any} */ p) => [
          p.number,
          p.title,
          // A fork's branch as owner:branch.
          p.head.repo?.full_name !== p.base.repo.full_name ? p.head.label : p.head.ref,
          shownState(p),
          p.created_at,
        ]),
      ),
    fields: PR_LIST,
    read: ({ get, base, options }) => {
      const state = wantedState(options, ['open', 'closed', 'merged', 'all']);
      const [into, from] = [options.base?.at(-1), options.head?.at(-1)];
      const wanted = labelsOf(options).map((l) => l.toLowerCase());
      const query = new URLSearchParams({ state: state === 'merged' ? 'closed' : state });
      if (into) query.set('base', into);
      // REST can't filter by label, and drops a filter it doesn't understand, so check each PR.
      return list(get, `${base}/pulls?${query}`, limitOf(options), (pr) => {
        const has = new Set(pr.labels.map((/** @type {any} */ l) => l.name.toLowerCase()));
        return (
          (state !== 'merged' || Boolean(pr.merged_at)) &&
          (!into || pr.base.ref === into) &&
          (!from || pr.head.ref === from) &&
          wanted.every((l) => has.has(l))
        );
      });
    },
  },
  'pr checks': {
    words: 1,
    flags: ['interval'],
    switches: ['watch', 'fail-fast'],
    text: printChecks,
    fields: {
      ...Object.fromEntries(
        [
          'name',
          'state',
          'link',
          'workflow',
          'event',
          'description',
          'startedAt',
          'completedAt',
        ].map((f) => [f, (/** @type {any} */ c) => c[f]]),
      ),
      bucket: (c) => bucket(c.state),
    },
    read: ({ get, base, words }) => checksOf(get, base, numberOf(words, 'pr checks')),
  },
  'issue view': {
    words: 1,
    switches: ['comments'],
    plain: viewText,
    fields: { ...ISSUE_LIST, ...comments },
    read: ({ get, base, words, fields }) => {
      const issue = get(`${base}/issues/${numberOf(words, 'issue view')}`);
      return withClosingPrs([issue], fields, get, base)[0];
    },
  },
  'issue list': {
    flags: ['state', 'label', 'limit'],
    plain: (issues) =>
      lines(
        issues.map((/** @type {any} */ i) => [
          i.number,
          i.state.toUpperCase(),
          i.title,
          labelNames(i),
          i.updated_at,
        ]),
      ),
    fields: ISSUE_LIST,
    read: ({ get, base, options, fields }) => {
      const query = new URLSearchParams({ state: wantedState(options, ['open', 'closed', 'all']) });
      const wanted = labelsOf(options);
      if (wanted.length > 0) query.set('labels', wanted.join(','));
      // REST counts pull requests as issues.
      const isIssue = (/** @type {any} */ i) => !i.pull_request;
      const issues = list(get, `${base}/issues?${query}`, limitOf(options), isIssue);
      return withClosingPrs(issues, fields, get, base);
    },
  },
  'label list': {
    flags: ['limit'],
    plain: (all) =>
      lines(all.map((/** @type {any} */ l) => [l.name, l.description ?? '', `#${l.color}`])),
    fields: {
      name: (l) => l.name,
      color: (l) => l.color,
      description: (l) => l.description ?? '',
    },
    read: ({ get, base, options }) => list(get, `${base}/labels`, limitOf(options)),
  },
  'repo view': {
    words: 1,
    fields: {
      name: (r) => r.name,
      nameWithOwner: (r) => r.full_name,
      url: (r) => r.html_url,
      description: (r) => r.description ?? '',
      isPrivate: (r) => r.private,
      visibility: (r) => r.visibility.toUpperCase(),
      defaultBranchRef: (r) => ({ name: r.default_branch }),
    },
    read: ({ get, base }) => get(base),
  },
  'release list': {
    flags: ['limit'],
    fields: { ...RELEASE, isLatest: (r) => r.isLatest },
    read: ({ get, base, options, fields }) => {
      const releases = list(get, `${base}/releases`, limitOf(options));
      if (!fields.includes('isLatest')) return releases;
      const latest = releases.some((r) => !r.draft && !r.prerelease)
        ? get(`${base}/releases/latest`).id
        : null;
      return releases.map((r) => ({ ...r, isLatest: r.id === latest }));
    },
  },
  'release view': {
    words: 1,
    fields: { ...RELEASE, url: (r) => r.html_url, body: (r) => r.body ?? '' },
    read: ({ get, base, words }) =>
      get(`${base}/releases/${words[0] ? `tags/${encodeURIComponent(words[0])}` : 'latest'}`),
  },
  'variable list': {
    fields: { ...SETTING, value: (v) => v.value },
    read: ({ get, base }) => counted(get, `${base}/actions/variables`, 'variables'),
  },
  'variable get': {
    words: 1,
    text: ({ get, base, words }) => {
      if (!words[0]) throw unsupported('`gh variable get` without a name');
      return `${get(`${base}/actions/variables/${encodeURIComponent(words[0])}`).value}\n`;
    },
  },
  'secret list': {
    fields: SETTING,
    read: ({ get, base }) => counted(get, `${base}/actions/secrets`, 'secrets'),
  },
};

/**
 * JSON on one line, or what a plain path such as `.url` picks from it. Any other jq is refused.
 * @param {any} value @param {string | undefined} jq @param {string} name
 */
function print(value, jq, name) {
  if (jq === undefined) return `${JSON.stringify(value)}\n`;
  if (!/^(?:\.[A-Za-z_]\w*)+$/.test(jq) || Array.isArray(value)) {
    throw unsupported(`--jq '${jq}' of \`gh ${name}\``);
  }
  const picked = jq
    .slice(1)
    .split('.')
    .reduce((/** @type {any} */ v, key) => v?.[key], value);
  return `${typeof picked === 'string' ? picked : JSON.stringify(picked ?? null)}\n`;
}

// @ts-check
// The guard's deny rules, D1–D9 in SPEC-guardrails. `evaluate` takes the PreToolUse hook input
// and returns allow, or deny with the rule id and a one-line reason for Claude. Everything here
// is pure apart from the lookups in `ctx`. Any tool without a rule is allowed.
import { resolve } from 'node:path';
import { REPO } from './gh-lookup.mjs';
import { argv, parseCommand, programName } from './shell.mjs';

/** @typedef {import('./shell.mjs').Command} Command */
/** @typedef {import('./shell.mjs').Word} Word */
/** @typedef {import('./shell.mjs').Dialect} Dialect */
/** @typedef {import('./gh-lookup.mjs').Lookup} Lookup */
/** @typedef {{ cwd: string, repo: string | null }} Where */
/**
 * @typedef {object} Context
 * @property {string} cwd       where the tool call runs
 * @property {string} home
 * @property {(dir: string) => string | null} branchAt  the branch checked out in `dir`
 * @property {(dir: string) => string | null} stageAt   the ledger stage of the repo at `dir`
 * @property {(selector: string | null, where: Where) => Lookup} prBase
 * @property {(runId: string, where: Where) => Lookup} runWorkflow
 */
/** @typedef {{ tool_name?: unknown, tool_input?: unknown }} HookInput */
/** @typedef {{ allow: true } | { allow: false, rule: string, reason: string }} Verdict */

/** @type {Verdict} */
const ALLOW = { allow: true };
/** @param {string} rule @param {string} reason @returns {Verdict} */
const deny = (rule, reason) => ({ allow: false, rule, reason });

const MSG = {
  mergeMain:
    'merging into main is your Gate 2 — open or update the release PR, and leave the merge to the user.',
  auto: 'auto-merge merges as soon as nothing blocks it — wait for CI to pass, then merge into develop without --auto.',
  admin: '--admin bypasses branch protection — wait for the required checks instead.',
  /** @param {string} pr @param {string} why */
  prUnknown: (pr, why) =>
    `couldn't confirm that PR ${pr} targets develop (${why}) — merge one PR by its number, from inside the repo.`,
  apiMerge:
    'merging through the API skips the base-branch check — use gh pr merge <n> --squash for a PR into develop (in a cloud session, the GitHub MCP merge tool).',
  alias: 'gh aliases can hide merges and other guarded commands — run the full gh command instead.',
  pushMain:
    'pushing to main is your Gate 2 — push a feature branch and open a PR into develop instead.',
  deleteMain: 'deleting main is never done by Claude — leave branch changes on main to the user.',
  forceShared:
    'force-pushing or deleting develop rewrites shared history — push a new commit instead.',
  sweep: '--all and --mirror push every branch, including main — push one named branch instead.',
  /** @param {string} why */
  branchUnknown: (why) =>
    `couldn't tell which branch this pushes to (${why}) — push with an explicit branch name, e.g. git push -u origin feat/12-thing.`,
  apiMain:
    "writing to main through GitHub's API skips Gate 2 — commit on a feature branch and open a PR into develop.",
  protection:
    'changing protection, environments, secrets, keys, webhooks or access is yours to do — say what is needed and stop.',
  secretWrite: 'setting or deleting secrets is yours to do — tell the user which secret is needed.',
  repo: 'changing, renaming or deleting the repository is yours to do — say what is needed and stop.',
  endpointUnknown: "couldn't read the API path of this write — write the path out in full.",
  queryUnknown: "couldn't read this GraphQL query — pass it inline with -f query='…'.",
  releaseWorkflow:
    'the release workflow runs only after Gate 2, or as your own rollback — merge the release PR, or ask the user to run it.',
  workflowUnknown:
    "couldn't tell which workflow this runs — name the workflow file, e.g. gh workflow run ci.yml.",
  release:
    'releases are created by release.yml after Gate 2 — leave GitHub releases to the release workflow.',
  /** @param {string} run @param {string} why */
  runUnknown: (run, why) =>
    `couldn't confirm run ${run} isn't a release run (${why}) — check it with gh run view, then rerun it by its id.`,
  rerunArgs:
    'a rerun takes one run id, with only --failed, --debug and one --repo owner/name, all written out',
  rerunApi: 'rerunning through the API skips the release-run check — use gh run rerun <run-id>.',
  /** @param {string} verb */
  railwayEnv: (verb) =>
    `railway ${verb} without an explicit non-production environment can touch production — add -e staging.`,
  railwayConfig:
    "railway config changes a Railway environment's settings: give -e staging. Applying it to production is the owner's setup step — say what's needed and stop.",
  railwayDelete:
    "deleting Railway projects or production environments is yours to do — say what's needed and stop.",
  railwayMcp:
    'production changes on Railway happen only through release.yml after Gate 2 — target staging instead.',
  eas: 'store submissions and production updates go through Gate 2 — use the preview profile or channel.',
  store:
    'sending a build to a store goes through Gate 2 — release.yml does it once the release PR is merged.',
  fastlane:
    "fastlane sends builds to the stores, and a lane's name doesn't say whether it does — run a tool that doesn't by its own name, such as fastlane scan. release.yml submits, after Gate 2.",
  publish:
    'publishing is a release step — build with --publish never and leave publishing to the release workflow.',
  /** @param {string} path */
  secretFile: (path) =>
    `${path} may hold secrets, and Claude must not read them — use .env.example, or ask the user which variable names exist.`,
  envDump:
    "printing the environment can expose secrets — print one variable you know isn't secret.",
  secretVar:
    "printing a secret's value exposes it — use it without printing it, or check only that it's set.",
  ghToken: 'printing the GitHub token exposes it — gh and git use it without showing it.',
  settings:
    ".claude/settings*.json holds the factory's hooks and deny list — only the user changes it (Define may write it from the template).",
  /** @param {string} path */
  protectedFile: (path) =>
    `${path} is part of the factory's guardrails — only the user changes it (with scripts/update-hooks.mjs for .factory/hooks).`,
  protectScript:
    'protect-repo.mjs changes repo protection, which is yours to do — print the command for the user to run in their own terminal.',
  hooksScript:
    'update-hooks.mjs replaces the guard itself, which only the user does — print the command for the user to run in their own terminal.',
  /** @param {string} reason */
  opaque: (reason) =>
    `couldn't follow this command (${reason}) and it mentions a guarded tool — run the commands directly, one per line.`,
};

// Commands that mention these are blocked when the parser can't follow them.
const RISKY =
  /\bgh(\.exe)?\b|\bgit\b[\s\S]*\bpush\b|\brailway\b|\beas(-cli)?\b|\btestflight\b|\bfastlane\b|electron-builder|\bpublish\b|\.env|\.pem\b|\.p12\b|\.pfx\b|\.mobileprovision\b|service[-_]account\S*(\.json|[*?])|credentials|printenv|settings(\.local)?\.json|\.factory|workflows[\\/]release|protect-repo|update-hooks/i;
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIAL/i;
const SECRET_VAR_REF =
  /\$\{?(?:env:)?\w*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIAL)\w*|%\w*(?:TOKEN|SECRET|PASSWORD|API_?KEY)\w*%/i;
const CURRENT_BRANCH =
  /^git\s+(branch\s+--show-current|rev-parse\s+--abbrev-ref\s+HEAD|symbolic-ref\s+(--short\s+HEAD|HEAD\s+--short))$/;

const CD = new Set(['cd', 'chdir', 'pushd', 'sl', 'set-location', 'push-location']);
const ECHOES = new Set([
  'echo',
  'printf',
  'write-output',
  'write-host',
  'write-information',
  'print',
  'out-host',
]);
// Commands that take secret file names as arguments without reading the files.
const NON_READERS = new Set(
  (
    'echo printf write-output write-host ls dir gci get-childitem test [ [[ test-path touch mkdir md ' +
    'rm rmdir rd del erase remove-item ri stat file which where cd chdir pushd sl set-location ' +
    'new-item ni chmod'
  ).split(' '),
);
/** Commands whose arguments are files, options aside. */
const TAKES_FILES = new Set(
  (
    'cat tac nl less more head tail base64 xxd od strings hexdump source . cp mv scp rsync install ' +
    'dd tar zip gzip openssl security open type get-content gc copy-item cpi copy move-item mi move'
  ).split(' '),
);
const SAFE_GIT_WITH_SECRETS = new Set(['status', 'check-ignore', 'ls-files', 'rm']);
const WRITERS = new Set(
  (
    'cp mv rm rmdir ln install touch truncate tee dd rsync scp unlink shred set-content sc ' +
    'add-content ac out-file copy-item cpi copy move-item mi move remove-item ri del erase rd ' +
    'rename-item ren rni new-item ni clear-content clc xcopy robocopy'
  ).split(' '),
);
const REMOVERS = new Set(
  'rm rmdir rd del erase remove-item ri mv move move-item mi rename-item ren rni unlink shred'.split(
    ' ',
  ),
);
const INLINE = /** @type {Record<string, string[]>} */ ({
  node: ['-e', '--eval', '-p', '--print'],
  python: ['-c'],
  perl: ['-e', '-E'],
  ruby: ['-e'],
  bun: ['-e', '--eval'],
  deno: ['eval'],
  php: ['-r'],
});
const RAILWAY_ENV_VERBS = new Set(
  'up redeploy restart down variables variable vars run shell connect ssh'.split(' '),
);
const RAILWAY_MCP_WRITES = new Set(
  'deploy redeploy restart variable variables set upsert up down delete remove rollback'.split(' '),
);
// The gh groups the rules below judge.
const GUARDED_GH = new Set('pr api secret ruleset repo workflow run release alias auth'.split(' '));
const D3_PATHS = [
  /\/pending_deployments\b/,
  /\/environments\b/,
  /\/rulesets\b/,
  /\/branches\/.+\/protection\b/,
  /\/secrets\b/,
  /\/collaborators\b/,
  /\/hooks\b/,
  /\/keys\b/,
  /\/actions\/permissions\b/,
  /\/transfer$/,
];

/**
 * @param {HookInput} input
 * @param {Context} ctx
 * @returns {Verdict}
 */
export function evaluate(input, ctx) {
  const tool = typeof input.tool_name === 'string' ? input.tool_name : '';
  const ti = /** @type {Record<string, unknown>} */ (
    input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}
  );
  const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : '');
  switch (tool) {
    case 'Bash':
      return checkShell(str(ti.command), 'bash', ctx);
    case 'PowerShell':
      return checkShell(str(ti.command), 'powershell', ctx);
    case 'Read':
      return checkFile(str(ti.file_path), false, ctx);
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
      return checkFile(str(ti.file_path), true, ctx);
    case 'NotebookEdit':
      return checkFile(str(ti.notebook_path), true, ctx);
    case 'Grep':
      return isSecretPath(str(ti.path), true) || isSecretPath(str(ti.glob))
        ? deny('D8', MSG.secretFile(str(ti.path) || str(ti.glob)))
        : ALLOW;
    default:
      return tool.startsWith('mcp__') ? checkMcp(tool, ti, ctx) : ALLOW;
  }
}

/** Whether a command mentions something the guard protects; used to fail closed. */
export const looksRisky = (/** @type {string} */ text) => RISKY.test(text);

// ---------------------------------------------------------------------------------------------
// Paths

/** @param {string} path */
function normPath(path) {
  return path
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^(\.\/)+/, '')
    .toLowerCase();
}

/** A railway.app host in a regular expression, `\.railway\.app`. */
const RAILWAY_HOST = /(?<!\\)\\+\.railway\\+\.app(?![\w-])/gi;
/**
 * Starts as a path does, not as a pattern: a drive, home, a variable, a root, `./` or `../`. A
 * slash or backslash is a root only before a name: not in `/\.up`, `//[a-z]`, `\S+` or `\b(`.
 */
const ROOTED = /^(?:[a-z]:|~|[$%]|\/[\w~-]|\.{1,2}[\\/]|\\+(?![bdsw][+*?{[(\\])[^.\\])/i;

/**
 * `path` without the railway.app hosts it searches for, whose escaped dots read as folders of a
 * Windows path. A real path keeps them, and so does one that may climb out again (`..`, a variable
 * or an escape): Windows resolves `.railway\.app\..\config.json` to the CLI's sign-in, though that
 * folder doesn't exist. A path put together from several arguments can't be told from a search, so
 * one relative to the home folder's parent can still pass. Every step is linear: a guard that times out blocks nothing.
 * @param {string} path
 */
function withoutRailwayHosts(path) {
  const first = path.search(RAILWAY_HOST);
  if (first < 0 || ROOTED.test(path)) return path;
  const rest = path.slice(first).replace(RAILWAY_HOST, ' ');
  return /[\\/]\s*(?:\.\s*[.%`]|[%`]|\.?\$[\w{(])/.test(rest) ? path : path.slice(0, first) + rest;
}

/**
 * D8: files that may hold secrets. `.env.example` is the one allowed `.env*` file.
 * @param {string} path
 * @param {boolean} [spaces]  the text is surely a path, so it may have spaces
 */
export function isSecretPath(path, spaces = false) {
  if (!path) return false;
  const norm = normPath(path).replace(/\/$/, '');
  const base = norm.slice(norm.lastIndexOf('/') + 1);
  if (!base || (!spaces && /\s/.test(base))) return false;
  if (base === '.env.example') return false;
  // .env, .env.local, .env.production, .envrc, and globs such as .env*; not .environments.
  if (/^\.env(rc)?($|[.*?_-])/.test(base)) return true;
  if (/\.(pem|p8|p12|pfx|key|keystore|jks|mobileprovision)$/.test(base)) return true;
  // A Google key, which submits to Google Play.
  if (/service[-_]account.*(\.json|[*?])$/.test(base)) return true;
  if (/^credentials[^/]*\.json$/.test(base) || base === '.credentials.json') return true;
  if (/(^|\/)\.config\/gh\/hosts\.yml$/.test(norm) || /(^|\/)github cli\/hosts\.yml$/.test(norm))
    return true;
  // The Railway CLI's own files (its sign-in is ~/.railway/config.json), but not a product's
  // committed IaC, `.railway/railway.ts`, or a search for a host.
  const railway = normPath(withoutRailwayHosts(path));
  if (/(^|\/)\.railway\/./.test(railway) && !/(^|\/)\.railway\/[^/]+\.ts$/.test(railway))
    return true;
  if (/(^|\/)\.ssh\/id_[^/]+$/.test(norm) && !base.endsWith('.pub')) return true;
  return /^\/proc\/[^/]+\/environ$/.test(norm);
}

/**
 * D9: why writing `path` is blocked, or null. While the ledger stage is `define`, the project's
 * own `.claude/settings.json` may be written (from the template).
 * @param {string} path
 * @param {string | null} cwd
 * @param {Context} ctx
 * @returns {string | null}
 */
export function protectedReason(path, cwd, ctx) {
  if (!path) return null;
  const norm = normPath(path);
  if (/(^|\/)\.claude\/settings[^/]*\.json$/.test(norm)) {
    const base = cwd ?? ctx.cwd;
    const expanded = path.replace(/^~(?=[\\/]|$)/, ctx.home);
    const target = resolve(base, expanded).replace(/\\/g, '/').toLowerCase();
    const userSettings = resolve(ctx.home, '.claude', 'settings.json')
      .replace(/\\/g, '/')
      .toLowerCase();
    const project =
      norm.endsWith('.claude/settings.json') && target !== userSettings && !/[$%]/.test(path);
    if (project && ctx.stageAt(base) === 'define') return null;
    return MSG.settings;
  }
  if (
    /(^|\/)\.github\/workflows\/(release[^/]*|sentry-issues)\.ya?ml$/.test(norm) ||
    /(^|\/)\.factory\/hooks(\/|$)/.test(norm) ||
    /(^|\/)\.factory\/ledger\.json$/.test(norm)
  ) {
    return MSG.protectedFile(path);
  }
  return null;
}

/**
 * The texts in a word that may be file names: the word, the value after `=`, and a name after `@`.
 * @param {string} text
 */
function pathCandidates(text) {
  const out = [text];
  const eq = text.indexOf('=');
  if (eq >= 0) out.push(text.slice(eq + 1));
  for (const c of [...out]) if (c.startsWith('@')) out.push(c.slice(1));
  return out;
}

/** @param {string} code */
const pathsIn = (code) => code.split(/[\s'"`(),;{}[\]<>|&+]+/).filter(Boolean);

/** A string literal in inline code. */
const STRING = /(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1/g;
/** A property access such as `.key` in `i.key`, `a?.pem` or `JSON.parse(s).env`. */
const PROPERTY = /(?<=[\w$)\]])\??\.[A-Za-z_$][\w$]*/g;

/**
 * D8: the words in inline interpreter code (`node -e`, `python -c`) that may be file names. Text
 * in quotes counts in full. Outside quotes a property access is code, not a file name, so `i.key`
 * is dropped while `./.env` still counts. If a quote is left open (an apostrophe in a comment, say),
 * which parts are quoted is unclear, so every word counts.
 * @param {string} code
 */
function codePathsIn(code) {
  /** @type {string[]} */
  const quoted = [];
  let bare = '';
  let at = 0;
  for (const m of code.matchAll(STRING)) {
    bare += ` ${code.slice(at, m.index)}`;
    quoted.push(m[0]);
    at = (m.index ?? 0) + m[0].length;
  }
  bare += ` ${code.slice(at)}`;
  if (/["'`]/.test(bare)) return pathsIn(code);
  return [...pathsIn(bare.replace(PROPERTY, '')), ...quoted.flatMap(pathsIn)];
}

/**
 * @param {string} path
 * @param {boolean} write
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkFile(path, write, ctx) {
  if (isSecretPath(path, true)) return deny('D8', MSG.secretFile(path));
  const reason = write ? protectedReason(path, ctx.cwd, ctx) : null;
  return reason ? deny('D9', reason) : ALLOW;
}

// ---------------------------------------------------------------------------------------------
// Shell commands

/**
 * @param {string} text
 * @param {Dialect} dialect
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkShell(text, dialect, ctx) {
  const parsed = parseCommand(text, dialect);
  /** @type {string | null} */
  let cwd = ctx.cwd;
  for (const cmd of parsed.commands) {
    const prog = cmd.words.length ? programName(cmd.words[0].text) : '';
    if (CD.has(prog) && !cmd.wrapper) {
      cwd = nextDir(cmd, cwd, ctx);
      continue;
    }
    const verdict = checkCommand(cmd, prog, cwd, ctx);
    if (!verdict.allow) return verdict;
  }
  if (parsed.opaque.length) {
    const inner = parsed.commands.map((c) => c.words.map((w) => w.text).join(' ')).join('\n');
    if (RISKY.test(text) || RISKY.test(inner))
      return deny('fail-closed', MSG.opaque(parsed.opaque[0]));
  }
  return ALLOW;
}

/**
 * The folder a `cd` leads to, or null when it can't be known.
 * @param {Command} cmd
 * @param {string | null} cwd
 * @param {Context} ctx
 */
function nextDir(cmd, cwd, ctx) {
  const args = cmd.words.slice(1).filter((w) => !/^-(L|P|e|@|path|literalpath)$/i.test(w.text));
  if (!args.length) return ctx.home;
  const target = args[0];
  if (target.dynamic || target.text === '-' || cwd === null) return null;
  return resolve(cwd, target.text.replace(/^~(?=[\\/]|$)/, ctx.home));
}

/**
 * @param {Command} cmd
 * @param {string} prog
 * @param {string | null} cwd
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkCommand(cmd, prog, cwd, ctx) {
  for (const r of cmd.redirects) {
    if (r.op === '<<<') continue;
    if (r.op === '<') {
      if (isSecretPath(r.target.text, true)) return deny('D8', MSG.secretFile(r.target.text));
      continue;
    }
    const reason = protectedReason(r.target.text, cwd, ctx);
    if (reason) return deny('D9', reason);
  }
  if (cmd.wrapper || !cmd.words.length) return ALLOW;
  const a = argv(cmd);
  const hidden = hiddenSubcommand(cmd, prog);
  if (hidden) return deny('fail-closed', MSG.opaque(hidden));
  const script = userOnlyScript(cmd, prog);
  if (script) return script;
  /** @type {Verdict} */
  let verdict = ALLOW;
  switch (prog) {
    case 'git':
      verdict = checkGit(cmd, a, cwd, ctx);
      break;
    case 'gh':
      verdict = checkGh(cmd, a, cwd, ctx);
      break;
    case 'railway':
      verdict = checkRailway(cmd);
      break;
    case 'eas':
      verdict = checkEas(cmd, a);
      break;
    case 'testflight':
      // It builds and submits, whatever its arguments.
      verdict = deny('D6', MSG.store);
      break;
    case 'fastlane':
      verdict = checkFastlane(cmd);
      break;
    case 'electron-builder':
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun':
    case 'changeset':
    case 'lerna':
      verdict = checkPublish(cmd, a, prog);
      break;
    default:
      break;
  }
  if (!verdict.allow) return verdict;
  verdict = checkSecrets(cmd, a, prog);
  if (!verdict.allow) return verdict;
  return checkWrites(cmd, a, prog, cwd, ctx);
}

const USER_ONLY_SCRIPT = /(?:^|[\\/])(protect-repo|update-hooks)\.mjs$/i;

/**
 * D3 / D9: the plugin scripts only the user runs. Reading them is fine; running them isn't.
 * @param {Command} cmd
 * @param {string} prog
 * @returns {Verdict | null}
 */
function userOnlyScript(cmd, prog) {
  const runners = ['node', 'bun', 'deno', 'tsx', 'npx'];
  const words = runners.includes(prog) ? cmd.words : cmd.words.slice(0, 1);
  for (const w of words) {
    const m = USER_ONLY_SCRIPT.exec(w.text.replace(/["']/g, ''));
    if (m)
      return m[1].toLowerCase() === 'protect-repo'
        ? deny('D3', MSG.protectScript)
        : deny('D9', MSG.hooksScript);
  }
  return null;
}

/**
 * gh's group and subcommand, wherever -R/--repo and its value sit around them; empty words are
 * passed over. `runtime`: a word up to the subcommand, a repo value included, is only known at
 * run time, so it may stand for several. `flagged`: another flag may have taken one of them as
 * its value. `gh api` has no subcommand: what follows it is its own.
 * @param {Command} cmd
 */
function ghCommand(cmd) {
  const w = cmd.words;
  /** @type {{ word: Word, next: number }[]} */
  const found = [];
  let runtime = false;
  let flagged = false;
  for (let k = 1; k < w.length && found.length < 2 && found[0]?.word.text !== 'api'; k++) {
    const t = w[k].text;
    runtime ||= w[k].dynamic;
    if (t === '-R' || t === '--repo') {
      k++;
      runtime ||= Boolean(w[k]?.dynamic);
    } else if (!t.startsWith('-')) {
      if (t) found.push({ word: w[k], next: k + 1 });
    } else if (!/^(-R.|--repo=|-h$|--help$)/.test(t)) {
      // After a group the rules don't judge, a flag changes nothing.
      flagged ||= !found.length || GUARDED_GH.has(found[0].word.text);
    }
  }
  return { group: found[0], sub: found[1], runtime, flagged };
}

/**
 * Why a guarded command can't be judged because what it does is only known at run time
 * (`$GH pr merge 5`, `gh $ACTION`, `git $CMD origin main`) or a flag hides it, or null.
 * @param {Command} cmd
 * @param {string} prog
 */
function hiddenSubcommand(cmd, prog) {
  const w = cmd.words;
  if (w[0].dynamic) {
    return RISKY.test(w.map((x) => x.raw).join(' '))
      ? 'the program is only known at run time'
      : null;
  }
  if (!['gh', 'git', 'railway', 'eas'].includes(prog)) return null;
  const unknown = `${prog}'s subcommand is only known at run time`;
  if (prog === 'gh') {
    const { group, sub, runtime, flagged } = ghCommand(cmd);
    if (runtime) return unknown;
    if (cmd.incomplete && (!group || (!sub && group.word.text !== 'api')))
      return "gh's subcommand comes from xargs";
    return flagged && w.some((x) => GUARDED_GH.has(x.text))
      ? "a flag before gh's subcommand may hide it"
      : null;
  }
  for (let k = 1; k < w.length; k++) {
    if (!w[k].text.startsWith('-')) return w[k].dynamic ? unknown : null;
    if (
      prog === 'git' &&
      ['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(w[k].text)
    )
      k++;
  }
  return null;
}

/**
 * The positional arguments from `start`, skipping options and the values of `valueOpts`.
 * @param {Command} cmd
 * @param {number} start
 * @param {string[]} valueOpts
 * @returns {Word[]}
 */
function positionals(cmd, start, valueOpts) {
  /** @type {Word[]} */
  const out = [];
  const w = cmd.words;
  for (let k = start; k < w.length; k++) {
    const t = w[k].text;
    if (t === '--') {
      out.push(...w.slice(k + 1));
      break;
    }
    if (t.startsWith('-') && t.length > 1) {
      if (valueOpts.includes(t)) k++;
      continue;
    }
    out.push(w[k]);
  }
  return out;
}

/**
 * The value of an option given as `-e X`, `--environment X`, `--environment=X` or `-eX`.
 * @param {Command} cmd
 * @param {string[]} names
 * @returns {Word | null}
 */
function optionWord(cmd, names) {
  const w = cmd.words;
  for (let k = 1; k < w.length; k++) {
    const t = w[k].text;
    for (const name of names) {
      if (t === name) return w[k + 1] ?? { ...w[k], text: '' };
      if (t.startsWith(`${name}=`)) return { ...w[k], text: t.slice(name.length + 1) };
      if (/^-[A-Za-z]$/.test(name) && t.startsWith(name) && t.length > 2 && !t.startsWith('--')) {
        return { ...w[k], text: t.slice(2) };
      }
    }
  }
  return null;
}

/** @param {string[]} a */
function gitSubcommand(a) {
  let k = 1;
  while (k < a.length && a[k].startsWith('-')) {
    k += ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(a[k])
      ? 2
      : 1;
  }
  return { sub: a[k] ?? '', at: k };
}

// D2 ----------------------------------------------------------------------------------------

/**
 * @param {Command} cmd
 * @param {string[]} a
 * @param {string | null} cwd
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkGit(cmd, a, cwd, ctx) {
  let dir = cwd;
  for (let k = 1; k < a.length && a[k].startsWith('-'); k++) {
    if (a[k] === '-C') {
      const w = cmd.words[k + 1];
      dir =
        dir !== null && w && !w.dynamic
          ? resolve(dir, w.text.replace(/^~(?=[\\/]|$)/, ctx.home))
          : null;
      k++;
    } else if (['-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(a[k]))
      k++;
  }
  const { sub, at } = gitSubcommand(a);
  return sub === 'push' ? checkPush(cmd, at + 1, dir, ctx) : ALLOW;
}

/**
 * @param {Command} cmd
 * @param {number} start
 * @param {string | null} dir
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkPush(cmd, start, dir, ctx) {
  const a = argv(cmd);
  let force = false;
  let sweep = false;
  let del = false;
  let dry = false;
  /** @type {Word[]} */
  const pos = [];
  for (let k = start; k < a.length; k++) {
    const o = a[k];
    if (o === '--') {
      pos.push(...cmd.words.slice(k + 1));
      break;
    }
    if (/^--(force|force-with-lease|force-if-includes)(=|$)/.test(o)) force = true;
    else if (o === '--mirror' || o === '--all' || o === '--branches') sweep = true;
    else if (o === '--delete') del = true;
    else if (o === '--dry-run') dry = true;
    else if (['--repo', '--receive-pack', '--exec', '--push-option', '-o'].includes(o)) k++;
    else if (/^-[A-Za-z]+$/.test(o)) {
      force ||= o.includes('f');
      del ||= o.includes('d');
      dry ||= o.includes('n');
    } else if (!o.startsWith('-')) pos.push(cmd.words[k]);
  }
  if (dry) return ALLOW;
  if (sweep) return deny('D2', MSG.sweep);
  if (cmd.incomplete) return deny('D2', MSG.branchUnknown('xargs supplies it'));
  const current = () => (dir === null ? null : ctx.branchAt(dir));
  const refspecs = pos.slice(1);
  if (!refspecs.length) {
    const branch = current();
    if (!branch) {
      return deny(
        'D2',
        MSG.branchUnknown(
          dir === null ? "the folder isn't known" : "the current branch couldn't be read",
        ),
      );
    }
    return judgeBranch(branch, force, del);
  }
  for (const spec of refspecs) {
    const dst = destination(spec, current);
    if (dst === null) return deny('D2', MSG.branchUnknown(`${spec.raw} is only known at run time`));
    const verdict = judgeBranch(dst, force || spec.text.startsWith('+'), del);
    if (!verdict.allow) return verdict;
  }
  return ALLOW;
}

/**
 * The remote branch a refspec writes to, or null when it can't be known.
 * @param {Word} spec
 * @param {() => string | null} current
 */
function destination(spec, current) {
  let text = spec.text;
  if (spec.dynamic) {
    for (const s of spec.subs) {
      const branch = CURRENT_BRANCH.test(s.inner) ? current() : null;
      if (!branch) return null;
      text = text.split(s.raw).join(branch);
    }
    if (/[$%`{]/.test(text)) return null;
  }
  text = text.replace(/^\+/, '');
  const colon = text.indexOf(':');
  let dst = colon >= 0 ? text.slice(colon + 1) || text.slice(0, colon) : text;
  if (dst === 'HEAD' || dst === '@') dst = current() ?? '';
  return dst ? dst.replace(/^refs\/heads\//, '') : null;
}

/**
 * @param {string} branch
 * @param {boolean} forced
 * @param {boolean} deleting
 * @returns {Verdict}
 */
function judgeBranch(branch, forced, deleting) {
  if (branch === 'main') return deny('D2', deleting ? MSG.deleteMain : MSG.pushMain);
  if (branch === 'develop' && (forced || deleting)) return deny('D2', MSG.forceShared);
  return ALLOW;
}

// D1, D3, D4 (gh) --------------------------------------------------------------------------

/**
 * @param {Command} cmd
 * @param {string[]} a
 * @param {string | null} cwd
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkGh(cmd, a, cwd, ctx) {
  const found = ghCommand(cmd);
  const group = found.group?.word.text ?? '';
  const sub = found.sub?.word.text ?? '';
  const after = found.sub?.next ?? a.length;
  const repoWord = optionWord(cmd, ['-R', '--repo']);
  const repo = repoWord && !repoWord.dynamic ? repoWord.text : null;
  switch (group) {
    case 'pr':
      return sub === 'merge' ? checkPrMerge(cmd, after, cwd, repo, ctx) : ALLOW;
    case 'api':
      return checkApi(cmd, found.group?.next ?? a.length);
    case 'secret':
      return ['set', 'delete', 'remove'].includes(sub) ? deny('D3', MSG.secretWrite) : ALLOW;
    case 'ruleset':
      return sub && !['list', 'ls', 'view', 'check'].includes(sub)
        ? deny('D3', MSG.protection)
        : ALLOW;
    case 'repo':
      return ['edit', 'delete', 'rename', 'archive', 'unarchive'].includes(sub)
        ? deny('D3', MSG.repo)
        : ALLOW;
    case 'workflow':
      return sub === 'run' ? checkWorkflowRun(cmd, after) : ALLOW;
    case 'run':
      return sub === 'rerun' ? checkRerun(cmd, found, cwd, ctx) : ALLOW;
    case 'release':
      return ['create', 'edit', 'delete', 'upload', 'delete-asset'].includes(sub)
        ? deny('D4', MSG.release)
        : ALLOW;
    case 'alias':
      return ['set', 'import'].includes(sub) ? deny('D1', MSG.alias) : ALLOW;
    case 'auth':
      return sub === 'token' ||
        (sub === 'status' && a.some((o) => o === '--show-token' || o === '-t'))
        ? deny('D8', MSG.ghToken)
        : ALLOW;
    default:
      return ALLOW;
  }
}

/**
 * @param {Command} cmd
 * @param {number} start
 * @param {string | null} cwd
 * @param {string | null} repo
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkPrMerge(cmd, start, cwd, repo, ctx) {
  const a = argv(cmd);
  if (a.includes('--auto')) return deny('D1', MSG.auto);
  if (a.includes('--admin')) return deny('D1', MSG.admin);
  const [selector] = positionals(cmd, start, [
    '-b',
    '--body',
    '-F',
    '--body-file',
    '-t',
    '--subject',
    '--match-head-commit',
    '-A',
    '--author-email',
    '-R',
    '--repo',
  ]);
  const label = selector ? selector.raw : 'for this branch';
  if (cmd.incomplete)
    return deny('D1', MSG.prUnknown('from xargs', 'its number is only known at run time'));
  if (selector?.dynamic)
    return deny('D1', MSG.prUnknown(label, 'its number is only known at run time'));
  if (optionWord(cmd, ['-R', '--repo'])?.dynamic)
    return deny('D1', MSG.prUnknown(label, 'its repo is only known at run time'));
  if (cwd === null) return deny('D1', MSG.prUnknown(label, "the folder isn't known"));
  const base = ctx.prBase(selector ? selector.text : null, { cwd, repo });
  if (!base.ok) return deny('D1', MSG.prUnknown(label, base.error));
  return base.value === 'main' ? deny('D1', MSG.mergeMain) : ALLOW;
}

/** The text with its percent escapes decoded, as GitHub reads a path; null when it can't be. */
function decoded(/** @type {string} */ text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/**
 * @param {Command} cmd
 * @param {number} start
 * @returns {Verdict}
 */
function checkApi(cmd, start) {
  const w = cmd.words;
  const a = argv(cmd);
  /** @type {string | null} */
  let method = null;
  let methodDynamic = false;
  /** @type {Word | null} */
  let endpoint = null;
  /** @type {{ typed: boolean, word: Word }[]} */
  const fields = [];
  let input = false;
  for (let k = start; k < a.length; k++) {
    const o = a[k];
    // A short flag that takes a value, alone or after the boolean -i: -X POST, -XPOST, -iX=POST.
    const short = /^-i*([XFfHqtpR])(?:=?([\s\S]+))?$/.exec(o);
    if (short) {
      const [, flag, attached] = short;
      const value = attached === undefined ? w[++k] : { ...w[k], text: attached };
      if (flag === 'X') {
        method = value?.text ?? '';
        methodDynamic = Boolean(value?.dynamic);
      } else if ((flag === 'f' || flag === 'F') && value) {
        fields.push({ typed: flag === 'F', word: value });
      }
    } else if (o === '--method') {
      method = a[k + 1] ?? '';
      methodDynamic = Boolean(w[k + 1]?.dynamic);
      k++;
    } else if (o.startsWith('--method=')) method = o.slice(9);
    else if (o === '--raw-field' || o === '--field') {
      if (w[k + 1]) fields.push({ typed: o === '--field', word: w[k + 1] });
      k++;
    } else if (/^--(raw-)?field=/.test(o)) {
      fields.push({
        typed: o.startsWith('--field'),
        word: { ...w[k], text: o.slice(o.indexOf('=') + 1) },
      });
    } else if (o === '--input') {
      input = true;
      k++;
    } else if (o.startsWith('--input=')) input = true;
    else if (
      ['--header', '--jq', '--template', '--cache', '--preview', '--hostname', '--repo'].includes(o)
    ) {
      k++;
    } else if (!o.startsWith('-') && !endpoint) endpoint = w[k];
  }
  if (!endpoint) return ALLOW;
  const m = method !== null ? method.toUpperCase() : fields.length || input ? 'POST' : 'GET';
  const write = methodDynamic || !['GET', 'HEAD'].includes(m);
  // A path known only at run time needn't decode: writing to it is denied below anyway.
  const written = endpoint.text;
  const read = decoded(written.replace(/[?#][\s\S]*$/, '')) ?? (endpoint.dynamic ? written : null);
  if (read === null) return deny('D3', MSG.endpointUnknown);
  // Judged both as written and as GitHub decodes it, so decoding only ever adds a match.
  const paths = [written.replace(/\?[\s\S]*$/, ''), read].map((p) =>
    p
      .toLowerCase()
      .replace(/^https?:\/\/[^/]+\//, '')
      .replace(/^\//, ''),
  );
  const at = (/** @type {RegExp} */ re) => paths.some((p) => re.test(p));
  /** @param {string} name */
  const field = (name) => fields.find((f) => f.word.text.startsWith(`${name}=`));

  if (paths.includes('graphql')) {
    if (input) return deny('D3', MSG.queryUnknown);
    const q = field('query');
    if (!q) return ALLOW;
    const query = q.word.text.slice(6);
    if (q.word.dynamic || (q.typed && query.startsWith('@'))) return deny('D3', MSG.queryUnknown);
    if (!/\bmutation\b/i.test(query)) return ALLOW;
    const names = [...query.matchAll(/(\w+)\s*\(/g)].map((x) => x[1].toLowerCase());
    if (names.some((x) => x.includes('merge'))) return deny('D1', MSG.apiMerge);
    if (
      names.some((x) =>
        /protection|ruleset|deployment|environment|secret|collaborator|(delete|update|transfer|archive)repository/.test(
          x,
        ),
      )
    ) {
      return deny('D3', MSG.protection);
    }
    if (names.some((x) => x.includes('release'))) return deny('D4', MSG.release);
    return ALLOW;
  }
  if (!write) return ALLOW;
  if (endpoint.dynamic) return deny('D3', MSG.endpointUnknown);
  if (at(/\/pulls\/[^/]+\/merge$/) || at(/\/merges$/)) return deny('D1', MSG.apiMerge);
  if (at(/\/git\/refs\/heads\/main$/)) return deny('D2', MSG.apiMain);
  if (
    at(/\/git\/refs\/heads\/develop$/) &&
    (m === 'DELETE' || field('force')?.word.text === 'force=true')
  ) {
    return deny('D2', MSG.forceShared);
  }
  if (at(/\/contents\//)) {
    const b = field('branch');
    if (!b || b.word.dynamic || b.word.text.slice(7) === 'main') return deny('D2', MSG.apiMain);
  }
  if (D3_PATHS.some(at) || (at(/^repos\/[^/]+\/[^/]+\/?$/) && m !== 'POST')) {
    return deny('D3', at(/\/secrets/) ? MSG.secretWrite : MSG.protection);
  }
  if (at(/\/releases(\/|$)/)) return deny('D4', MSG.release);
  const release = paths.some((p) => {
    const dispatch = /\/actions\/workflows\/([^/]+)\/dispatches$/.exec(p);
    return dispatch && (dispatch[1].includes('release') || /^\d+$/.test(dispatch[1]));
  });
  if (release) return deny('D4', MSG.releaseWorkflow);
  if (at(/\/actions\/(runs|jobs)\/[^/]+\/rerun/)) return deny('D4', MSG.rerunApi);
  return ALLOW;
}

/**
 * @param {Command} cmd
 * @param {number} start
 * @returns {Verdict}
 */
function checkWorkflowRun(cmd, start) {
  const [name] = positionals(cmd, start, [
    '-f',
    '-F',
    '--raw-field',
    '--field',
    '-r',
    '--ref',
    '-R',
    '--repo',
  ]);
  if (!name) return ALLOW;
  if (name.dynamic || /^\d+$/.test(name.text)) return deny('D4', MSG.workflowUnknown);
  return /release/i.test(name.text) ? deny('D4', MSG.releaseWorkflow) : ALLOW;
}

/**
 * A rerun is judged by the workflow of the run it names, so it may name nothing else: gh also
 * takes a job (`-j`), which wins over the run id. Allowed: one literal run id, --failed,
 * -d/--debug and at most one literal -R/--repo, as owner/name.
 * @param {Command} cmd
 * @param {ReturnType<typeof ghCommand>} found
 * @param {string | null} cwd
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkRerun(cmd, found, cwd, ctx) {
  const skip = [found.group, found.sub].map((x) => (x ? x.next - 1 : 0));
  let plain = !cmd.incomplete;
  /** @type {string[]} */
  const ids = [];
  /** @type {string[]} */
  const repos = [];
  for (let k = 1; k < cmd.words.length; k++) {
    if (skip.includes(k)) continue;
    const { text, dynamic } = cmd.words[k];
    const attached = /^(?:--repo=|-R=?)(.+)$/.exec(text);
    if (dynamic) plain = false;
    if (text === '-R' || text === '--repo') {
      const value = cmd.words[++k];
      if (value?.dynamic) plain = false;
      repos.push(value?.text ?? '');
    } else if (attached) repos.push(attached[1]);
    else if (/^\d+$/.test(text)) ids.push(text);
    else if (!/^(--failed|--debug|-d)$/.test(text)) plain = false;
  }
  const [id] = ids;
  const [repo = null] = repos;
  if (!plain || ids.length !== 1 || repos.length > 1 || (repo !== null && !REPO.test(repo)))
    return deny('D4', MSG.runUnknown(id ?? '(none given)', MSG.rerunArgs));
  if (cwd === null) return deny('D4', MSG.runUnknown(id, "the folder isn't known"));
  const run = ctx.runWorkflow(id, { cwd, repo });
  if (!run.ok) return deny('D4', MSG.runUnknown(id, run.error));
  return /release/i.test(run.value) ? deny('D4', MSG.releaseWorkflow) : ALLOW;
}

// D5–D7 ------------------------------------------------------------------------------------

/**
 * @param {Command} cmd
 * @returns {Verdict}
 */
function checkRailway(cmd) {
  const pos = positionals(cmd, 1, ['-e', '--environment', '-s', '--service', '-p', '--project']);
  const sub = (pos[0]?.text ?? '').toLowerCase();
  if (sub === 'delete') return deny('D5', MSG.railwayDelete);
  if (
    (sub === 'environment' || sub === 'env') &&
    ['delete', 'rm', 'remove'].includes(pos[1]?.text ?? '') &&
    pos.slice(2).some((w) => w.dynamic || /prod/i.test(w.text))
  ) {
    return deny('D5', MSG.railwayDelete);
  }
  // `railway config apply` writes a service's settings (start command, pre-deploy, source) to an
  // environment, and `config migrate cutover` / `undo` switch its config file path; with no -e
  // they act on the linked environment, which may be production. Plan, pull and the like only
  // read, and partial release / transfer change only ownership records.
  const configWrite =
    sub === 'config' &&
    (pos[1]?.text === 'apply' ||
      (pos[1]?.text === 'migrate' &&
        pos.slice(2).some((w) => w.text === 'cutover' || w.text === 'undo')));
  if (!configWrite && !RAILWAY_ENV_VERBS.has(sub)) return ALLOW;
  const env = optionWord(cmd, ['-e', '--environment']);
  if (!env || !env.text || env.dynamic || /prod/i.test(env.text))
    return deny('D5', configWrite ? MSG.railwayConfig : MSG.railwayEnv(sub));
  return ALLOW;
}

/**
 * @param {Command} cmd
 * @param {string[]} a
 * @returns {Verdict}
 */
function checkEas(cmd, a) {
  const pos = positionals(cmd, 1, [
    '--channel',
    '--branch',
    '-p',
    '--platform',
    '--profile',
    '-e',
    '--message',
    '-m',
    '--destination-channel',
    '--destination-branch',
    '--group',
    '--runtime-version',
  ]);
  const sub = pos[0]?.text ?? '';
  if (!pos.length && cmd.incomplete) return deny('D6', MSG.eas);
  if (sub === 'submit' || sub.startsWith('submit:')) return deny('D6', MSG.eas);
  if (sub === 'build' && a.some((o) => o.startsWith('--auto-submit'))) return deny('D6', MSG.eas);
  // A workflow file can submit.
  if (
    sub === 'workflow:run' ||
    (sub === 'workflow' && pos.slice(1).some((w) => w.dynamic || w.text === 'run'))
  )
    return deny('D6', MSG.store);
  if (sub === 'update' || sub.startsWith('update:')) {
    for (const name of ['--channel', '--branch', '--destination-channel', '--destination-branch']) {
      const w = optionWord(cmd, [name]);
      if (w && (w.dynamic || /production/i.test(w.text))) return deny('D6', MSG.eas);
    }
  }
  if (
    /^channel:(edit|rollout|delete|pause|resume)$/.test(sub) &&
    pos.slice(1).some((w) => w.dynamic || /production/i.test(w.text))
  ) {
    return deny('D6', MSG.eas);
  }
  if (sub === 'deploy' && a.some((o) => o === '--prod' || o === '--production'))
    return deny('D6', MSG.eas);
  return ALLOW;
}

// What fastlane does without sending anything anywhere. The rest upload, or are a product's own
// lanes, whose names don't say what they do.
const FASTLANE_LOCAL = new Set(
  (
    'init new_action new_plugin add_plugin install_plugins update_plugins search_plugins actions ' +
    'action lanes list docs help scan run_tests gym build_app build_ios_app build_mac_app ' +
    'build_android_app snapshot capture_ios_screenshots screengrab capture_android_screenshots ' +
    'frameit precheck env enable_auto_complete increment_build_number increment_version_number cocoapods'
  ).split(' '),
);

/**
 * D6: `fastlane [run] <tool>` or `fastlane [ios|android|mac] <lane>`.
 * @param {Command} cmd
 * @returns {Verdict}
 */
function checkFastlane(cmd) {
  // RubyGems takes a version as the first argument, `_2.2_`.
  const pos = positionals(cmd, 1, ['--env']).filter((w) => !/^_[\d.]+_$/.test(w.text));
  // Only as its own last word: after an option it can be that option's value, and after `--` a name.
  const words = cmd.words.map((w) => w.text);
  const help = words.at(-1) === '--help' && !words.at(-2)?.startsWith('-') && !words.includes('--');
  if (help && !cmd.incomplete) return ALLOW;
  if (pos[0]?.text === 'run') pos.shift();
  if (!pos.length) return cmd.incomplete ? deny('D6', MSG.fastlane) : ALLOW;
  // After a platform comes a lane, whatever its name.
  return FASTLANE_LOCAL.has(pos[0].text.toLowerCase()) ? ALLOW : deny('D6', MSG.fastlane);
}

/**
 * @param {Command} cmd
 * @param {string[]} a
 * @param {string} prog
 * @returns {Verdict}
 */
function checkPublish(cmd, a, prog) {
  if (prog === 'electron-builder') {
    if (
      positionals(cmd, 1, ['-p', '--publish', '-c', '--config', '--projectDir']).some(
        (w) => w.text === 'publish',
      )
    ) {
      return deny('D7', MSG.publish);
    }
    const p = optionWord(cmd, ['-p', '--publish']);
    if (p && (p.dynamic || /^(always|ontag|ontagordraft)$/i.test(p.text)))
      return deny('D7', MSG.publish);
    return ALLOW;
  }
  if (a.includes('--dry-run')) return ALLOW;
  const valueOpts = [
    '--filter',
    '-F',
    '--dir',
    '-C',
    '--prefix',
    '--workspace',
    '--registry',
    '--tag',
    '--access',
    '--otp',
    '--cwd',
  ];
  if (prog !== 'pnpm') valueOpts.push('-w');
  const pos = positionals(cmd, 1, valueOpts);
  const sub = pos[0]?.text;
  if (sub === 'publish' || (prog === 'yarn' && sub === 'npm' && pos[1]?.text === 'publish'))
    return deny('D7', MSG.publish);
  return ALLOW;
}

// D8 ---------------------------------------------------------------------------------------

/**
 * @param {Command} cmd
 * @param {string[]} a
 * @param {string} prog
 * @returns {Verdict}
 */
function checkSecrets(cmd, a, prog) {
  const args = a.slice(1);
  if (prog === 'printenv') {
    const names = args.filter((x) => !x.startsWith('-'));
    if (!names.length || names.some((x) => SECRET_NAME.test(x))) return deny('D8', MSG.envDump);
  }
  if (prog === 'env') return deny('D8', MSG.envDump); // the parser leaves `env` only when it runs nothing
  if (prog === 'set' && !args.length) return deny('D8', MSG.envDump);
  if (prog === 'export' && (!args.length || (args.length === 1 && args[0] === '-p')))
    return deny('D8', MSG.envDump);
  if (
    (prog === 'declare' || prog === 'typeset') &&
    args.every((x) => /^-[a-zA-Z]+$/.test(x)) &&
    (!args.length || args.some((x) => /[xp]/.test(x)))
  ) {
    return deny('D8', MSG.envDump);
  }
  if (['get-childitem', 'gci', 'ls', 'dir', 'get-item', 'gi'].includes(prog)) {
    if (args.some((x) => /^env:[\\/*]?$/i.test(x) || (/^env:/i.test(x) && SECRET_NAME.test(x))))
      return deny('D8', MSG.envDump);
  }
  if (cmd.words.some((w) => /GetEnvironmentVariables\s*\(/i.test(w.text)))
    return deny('D8', MSG.envDump);
  if (
    (ECHOES.has(prog) || (cmd.words.length === 1 && cmd.words[0].dynamic)) &&
    cmd.words.some((w) => SECRET_VAR_REF.test(w.raw))
  ) {
    return deny('D8', MSG.secretVar);
  }
  const safeGit = prog === 'git' && SAFE_GIT_WITH_SECRETS.has(gitSubcommand(a).sub);
  if (!NON_READERS.has(prog) && !safeGit) {
    // Elsewhere a text with spaces is a message or a pattern, not a file's name.
    const files =
      TAKES_FILES.has(prog) ||
      (prog === 'git' && /^(add|stage|mv|show|diff)$/.test(gitSubcommand(a).sub));
    for (const w of cmd.words.slice(1)) {
      for (const p of pathCandidates(w.text))
        if (isSecretPath(p, files)) return deny('D8', MSG.secretFile(p));
    }
  }
  const code = inlineCode(a, prog);
  if (code !== null)
    for (const p of codePathsIn(code)) if (isSecretPath(p)) return deny('D8', MSG.secretFile(p));
  return ALLOW;
}

/**
 * The code passed inline to an interpreter (`node -e …`, `python -c …`), or null.
 * @param {string[]} a
 * @param {string} prog
 */
function inlineCode(a, prog) {
  const flags = INLINE[prog];
  if (!flags) return null;
  for (let k = 1; k < a.length; k++) if (flags.includes(a[k])) return a[k + 1] ?? null;
  return null;
}

// D9 ---------------------------------------------------------------------------------------

/**
 * @param {Command} cmd
 * @param {string[]} a
 * @param {string} prog
 * @param {string | null} cwd
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkWrites(cmd, a, prog, cwd, ctx) {
  const gitSub = prog === 'git' ? gitSubcommand(a).sub : '';
  const removal = REMOVERS.has(prog) || gitSub === 'rm' || gitSub === 'mv';
  let writes = WRITERS.has(prog);
  if (prog === 'sed') writes = a.some((x) => /^(-[a-zA-Z]*i|--in-place)/.test(x));
  if (prog === 'perl') writes = a.some((x) => /^-[a-zA-Z]*i/.test(x));
  if (prog === 'git') writes = ['rm', 'mv', 'checkout', 'restore', 'reset'].includes(gitSub);
  if (writes) {
    for (const w of cmd.words.slice(1)) {
      for (const p of pathCandidates(w.text)) {
        const reason =
          protectedReason(p, cwd, ctx) ??
          (removal &&
          /(^|\/)(\.factory|\.claude|\.github|\.github\/workflows)\/?$/.test(normPath(p))
            ? MSG.protectedFile(p)
            : null);
        if (reason) return deny('D9', reason);
      }
    }
  }
  const code = inlineCode(a, prog);
  const apiCall = cmd.words.find((w) =>
    /\]::(Write|Append|Copy|Move|Delete|Replace|Create)/i.test(w.text),
  );
  for (const text of [code, apiCall?.text]) {
    if (text == null) continue;
    for (const p of pathsIn(text)) {
      const reason = protectedReason(p, cwd, ctx);
      if (reason) return deny('D9', reason);
    }
  }
  return ALLOW;
}

// MCP tools ----------------------------------------------------------------------------------

/**
 * @param {string} tool
 * @param {Record<string, unknown>} ti
 * @param {Context} ctx
 * @returns {Verdict}
 */
function checkMcp(tool, ti, ctx) {
  const name = tool.toLowerCase();
  let json;
  try {
    json = JSON.stringify(ti) ?? '';
  } catch {
    json = '';
  }
  if (name.includes('railway')) {
    const parts = name.split(/__|[_-]/);
    if (parts.some((p) => RAILWAY_MCP_WRITES.has(p)) && /production/i.test(json))
      return deny('D5', MSG.railwayMcp);
  }
  if (name.includes('github')) {
    if (/merge_pull_request|merge_pr$/.test(name)) {
      const n = ti.pull_number ?? ti.pullNumber ?? ti.number;
      if (typeof n !== 'number' && typeof n !== 'string')
        return deny('D1', MSG.prUnknown('(none given)', 'no PR number'));
      const repo =
        typeof ti.owner === 'string' && typeof ti.repo === 'string'
          ? `${ti.owner}/${ti.repo}`
          : null;
      const base = ctx.prBase(String(n), { cwd: ctx.cwd, repo });
      if (!base.ok) return deny('D1', MSG.prUnknown(String(n), base.error));
      if (base.value === 'main') return deny('D1', MSG.mergeMain);
    }
    if (name.includes('auto_merge') && !name.includes('disable')) return deny('D1', MSG.auto);
    if (/push_files|create_or_update_file|delete_file/.test(name)) {
      const b = ti.branch;
      if (typeof b !== 'string' || !b || b === 'main') return deny('D2', MSG.apiMain);
    }
    if (name.includes('release') && /create|update|delete|upload/.test(name))
      return deny('D4', MSG.release);
    if (
      /secret|branch_protection|ruleset|collaborator/.test(name) &&
      /create|update|delete|set|add|remove/.test(name)
    ) {
      return deny('D3', MSG.protection);
    }
  }
  return ALLOW;
}

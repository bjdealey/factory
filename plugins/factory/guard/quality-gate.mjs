// @ts-check
// Stop / SubagentStop hook: Claude can't finish while the product's checks fail. Product repos
// run a pinned copy from .factory/hooks/, registered in .claude/settings.json as
//   node "${CLAUDE_PROJECT_DIR}/.factory/hooks/quality-gate.mjs"
// It runs `pnpm -s factory:check` (tsc, eslint, vitest on what changed) only when there is
// work to check: changes, or commits that would change the base branch, while the ledger says
// build, verify or operate (or, with no ledger, as in cloud runs, on a feat/fix/chore/claude
// branch). A subagent is checked only in a worktree of its own: one that shares the session's
// checkout, such as a reviewer, can't answer for what others left there, and the session's own
// stop checks it.
// A failure blocks the stop (exit 2) with the first 40 lines of output, so Claude keeps
// working. After 3 blocks in a row it lets the stop through and records the block in the
// ledger, so the workflow marks the issue blocked instead of merging it.
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { currentBranch, factoryDir, gitDirOf, ledgerStage, mainCheckout } from './lib/repo.mjs';

const STAGES = new Set(['build', 'verify', 'operate']);
const BRANCHES = /^(feat|fix|chore|claude)\//;
const MAX_BLOCKS = 3;
const MAX_LINES = 40;
const DEFAULT_TIMEOUT_MS = 6 * 60 * 1000;

/**
 * @typedef {object} CheckResult
 * @property {'pass' | 'fail' | 'timeout' | 'missing'} outcome
 * @property {string} output
 */

/**
 * @param {string[]} args
 * @param {string} cwd
 */
function git(args, cwd) {
  // In a partial clone git would fetch what it lacks, and the gate must not need the network. This
  // allows no transport at all (GIT_NO_LAZY_FETCH is missing from some versions).
  const env = { ...process.env, GIT_ALLOW_PROTOCOL: 'none' };
  const r = spawnSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  return r.status === 0 ? String(r.stdout).trim() : null;
}

/** The first of develop / main that exists, locally or on origin. */
function baseRef(/** @type {string} */ cwd) {
  for (const ref of ['origin/develop', 'develop', 'origin/main', 'main']) {
    if (git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd)) return ref;
  }
  return null;
}

/**
 * Whether a subagent stopping in `cwd` has a worktree of its own. The hook's input gives the
 * agent's folder, and CLAUDE_PROJECT_DIR is the session's, which can be a linked worktree too.
 * @param {string} cwd
 */
function hasOwnWorktree(cwd) {
  const agent = gitDirOf(cwd);
  // Only a linked worktree's git folder has this file.
  if (!agent || !existsSync(join(agent.gitDir, 'commondir'))) return false;
  const project = process.env.CLAUDE_PROJECT_DIR;
  const session = project ? gitDirOf(project) : null;
  if (!session) return true;
  try {
    return realpathSync.native(session.gitDir) !== realpathSync.native(agent.gitDir);
  } catch {
    return true; // the session's worktree is gone
  }
}

/**
 * Whether there is anything to check: uncommitted changes, or commits that would change the base.
 * After a squash merge the branch's commits are still ahead, but merging them changes nothing.
 * @param {string} cwd
 * @param {string | null} base
 */
function hasWork(cwd, base) {
  // The option is for a git setting that hides new files.
  const status = git(['status', '--porcelain', '--untracked-files=normal'], cwd);
  if (status) return true;
  if (!base) return false;
  if (Number(git(['rev-list', '--count', `${base}..HEAD`], cwd) ?? 0) === 0) return false;
  if (status === null) return true; // it failed, so the tree may not be clean
  // null for a conflict, or a git that can't do this: then there's work, as far as we know.
  const merged = git(['merge-tree', '--write-tree', '--no-messages', base, 'HEAD'], cwd);
  return merged === null || merged !== git(['rev-parse', `${base}^{tree}`], cwd);
}

/**
 * Runs `pnpm -s factory:check`, killing the whole process tree on timeout.
 * @param {string} cwd
 * @param {string | null} base
 * @param {number} timeoutMs
 * @returns {Promise<CheckResult>}
 */
function runCheck(cwd, base, timeoutMs) {
  return new Promise((done) => {
    const windows = process.platform === 'win32';
    const env = { ...process.env, FACTORY_BASE: base ?? '' };
    const child = windows
      ? spawn('pnpm -s factory:check', { cwd, env, shell: true, windowsHide: true })
      : spawn('pnpm', ['-s', 'factory:check'], { cwd, env, detached: true });
    let output = '';
    let finished = false;
    /** @param {CheckResult} result */
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      done(result);
    };
    const timer = setTimeout(() => {
      try {
        if (windows)
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
        else if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
      finish({ outcome: 'timeout', output });
    }, timeoutMs);
    child.stdout?.on('data', (d) => (output += d));
    child.stderr?.on('data', (d) => (output += d));
    child.on('error', (err) => {
      const missing = /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT';
      finish({ outcome: missing ? 'missing' : 'fail', output: err.message });
    });
    child.on('exit', (code) => {
      // On Windows, cmd.exe reports a missing command with exit code 1 and this message.
      const missing = code !== 0 && /'pnpm' is not recognized/.test(output);
      // Let the pipes drain briefly, then finish even if a grandchild still holds them.
      setTimeout(
        () => finish({ outcome: code === 0 ? 'pass' : missing ? 'missing' : 'fail', output }),
        50,
      );
    });
  });
}

/**
 * @param {string} output
 */
function firstLines(output) {
  return output
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line, k, all) => line.trim() || (k > 0 && all[k - 1].trim()))
    .slice(0, MAX_LINES)
    .join('\n')
    .trim();
}

/** The first line that looks like the failure, for the ledger. */
function summary(/** @type {string} */ output) {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const pick = lines.find((l) => /error|fail|✗|×|FAIL/i.test(l)) ?? lines[0] ?? 'no output';
  return pick.length > 120 ? `${pick.slice(0, 117)}...` : pick;
}

/**
 * The plugin's ledger CLI. Product repos hold only the hooks, so it's found in the installed
 * plugin: CLAUDE_PLUGIN_ROOT if set, else the newest factory version in the plugin cache.
 * FACTORY_LEDGER_BIN names it directly (tests).
 * @param {NodeJS.ProcessEnv} env
 */
function findLedgerBin(env = process.env) {
  if (env.FACTORY_LEDGER_BIN) return env.FACTORY_LEDGER_BIN;
  if (env.CLAUDE_PLUGIN_ROOT) {
    const bin = join(env.CLAUDE_PLUGIN_ROOT, 'bin', 'ledger.mjs');
    if (existsSync(bin)) return bin;
  }
  const cache = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins', 'cache');
  /** @type {{ version: number[], bin: string }[]} */
  const found = [];
  try {
    for (const marketplace of readdirSync(cache)) {
      const dir = join(cache, marketplace, 'factory');
      if (!existsSync(dir)) continue;
      for (const version of readdirSync(dir)) {
        const bin = join(dir, version, 'bin', 'ledger.mjs');
        if (existsSync(bin))
          found.push({ version: version.split(/[.-]/).map((n) => Number(n) || 0), bin });
      }
    }
  } catch {
    return null;
  }
  found.sort((a, b) => {
    for (let k = 0; k < Math.max(a.version.length, b.version.length); k++) {
      const diff = (b.version[k] ?? 0) - (a.version[k] ?? 0);
      if (diff) return diff;
    }
    return 0;
  });
  return found[0]?.bin ?? null;
}

/**
 * @param {string} file
 * @returns {Record<string, { blocks: number, at: string }>}
 */
function readState(file) {
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    return state &&
      typeof state === 'object' &&
      state.sessions &&
      typeof state.sessions === 'object'
      ? state.sessions
      : {};
  } catch {
    return {};
  }
}

/**
 * @param {string} file
 * @param {Record<string, { blocks: number, at: string }>} sessions
 */
function writeState(file, sessions) {
  const recent = Object.entries(sessions)
    .sort((a, b) => b[1].at.localeCompare(a[1].at))
    .slice(0, 20);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ sessions: Object.fromEntries(recent) }, null, 2)}\n`);
  renameSync(tmp, file);
}

async function main() {
  /** @type {Record<string, unknown>} */
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return; // Nothing to judge: never trap Claude because of bad hook input.
  }
  const cwd =
    (typeof input.cwd === 'string' && input.cwd) || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const root = mainCheckout(cwd);
  if (!root) return;
  if (input.hook_event_name === 'SubagentStop' && !hasOwnWorktree(cwd)) return;
  const stage = ledgerStage(cwd);
  const branch = currentBranch(cwd) ?? '';
  if (stage !== null ? !STAGES.has(stage) : !BRANCHES.test(branch)) return;
  const base = baseRef(cwd);
  if (!hasWork(cwd, base)) return;

  const dir = factoryDir(cwd) ?? join(root, '.factory');
  mkdirSync(dir, { recursive: true });
  const stateFile = join(dir, 'quality-gate.json');
  const sessions = readState(stateFile);
  const key = `${input.session_id ?? 'unknown'}:${input.agent_id ?? 'main'}`;
  const now = process.env.FACTORY_NOW || new Date().toISOString();
  // A stop that doesn't follow one of our blocks starts a new run of attempts.
  const previous = input.stop_hook_active === true ? (sessions[key]?.blocks ?? 0) : 0;

  const timeout = Number(process.env.FACTORY_CHECK_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const result = await runCheck(cwd, base, timeout);
  if (result.outcome === 'pass') {
    if (sessions[key]) {
      delete sessions[key];
      writeState(stateFile, sessions);
    }
    return;
  }

  const minutes = Math.round(timeout / 60000);
  const reason =
    result.outcome === 'timeout'
      ? `factory:check timed out after ${minutes || '<1'} min — make the slow tests faster, or run fewer of them per change.`
      : result.outcome === 'missing'
        ? 'pnpm is not installed here — install it (corepack enable pnpm), then finish.'
        : 'factory:check failed — fix these, then finish:';
  const detail = firstLines(result.output);

  if (previous >= MAX_BLOCKS) {
    delete sessions[key];
    writeState(stateFile, sessions);
    const issue = /^(?:feat|fix|chore|claude)\/(\d+)/.exec(branch)?.[1];
    const why = `quality gate failed ${MAX_BLOCKS}x: ${result.outcome === 'fail' ? summary(result.output) : result.outcome}`;
    const ledgerBin = stage !== null ? findLedgerBin() : null;
    let recorded = false;
    if (ledgerBin) {
      const args = [ledgerBin, 'block', why, ...(issue ? ['--issue', issue] : [])];
      recorded = spawnSync(process.execPath, args, { cwd: root, windowsHide: true }).status === 0;
    }
    const message = recorded
      ? `Quality gate: still failing after ${MAX_BLOCKS} tries, so the stop is allowed and the ledger is blocked (${why}).`
      : `Quality gate: still failing after ${MAX_BLOCKS} tries, so the stop is allowed (${why}). Mark the issue blocked instead of merging it.`;
    process.stdout.write(`${JSON.stringify({ systemMessage: message })}\n`);
    return;
  }

  sessions[key] = { blocks: previous + 1, at: now };
  writeState(stateFile, sessions);
  process.stderr.write(`${reason}${detail ? `\n${detail}` : ''}\n`);
  process.exitCode = 2;
}

await main();

// @ts-check
// The factory's run ledger: .factory/ledger.json in the product repo's main checkout. It is a
// git-ignored cache of what GitHub knows about the pipeline, plus local run metrics
// (SPEC-foundation). Every change is locked, validated against the schema, written atomically
// and appended to .factory/runs.jsonl.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { whereAdoption } from './lib/adoption.mjs';
import { readApproval } from './lib/cycle.mjs';
import { lastBuildRun, readRuns, recordEnd, recordStart, runNumber } from './lib/build-runs.mjs';
import { writeFileAtomic } from './lib/fs-atomic.mjs';
import { GitHubUnavailableError, ghJson } from './lib/gh.mjs';
import * as core from './lib/ledger-core.mjs';
import { LockTimeoutError, withLock } from './lib/lock.mjs';
import { trackAllBranches } from './lib/origin.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';
import { PLATFORMS, PRODUCT_FILE, ProductError, readProduct } from './lib/product.mjs';
import { fetchGitHubState, rebuildLedger } from './lib/rebuild.mjs';
import { nextAction } from './lib/summary.mjs';

/** @typedef {import('./lib/ledger-core.mjs').Ledger} Ledger */

const USAGE = `usage: node ledger.mjs <command>
  init --product <name> --repo <owner/name> --platforms <web,api,...>
  get [--field <path>]                e.g. --field stage, --field gates.gate1.state
  set-stage <stage>
  gate <gate1|gate2> <pending|passed> --pr <n>
  new-cycle                           a feature on a released product: stage gate1, gates cleared
  issue <n> <state> [--pr <m>] [--attempt]
  run-start <workflow>                prints the run id
  run-start build --issues <n,n,...> --limit <n>
                                      also records the run on the spec PR; if GitHub doesn't take
                                      that, no run starts
  run-end <id> <ok|failed|interrupted> --agent-calls <n> [--note "..."]
  release <tag>                       a published release, e.g. v0.1.0; stage operate
  block "<reason>" [--issue <n>]
  unblock
  rebuild [--platforms <web,api,...>] [--new]
                                     from GitHub, read-only; keeps runs and any block.
                                     --new: allow a ledger for a repo with no factory PRs or issues yet
  validate
exit codes: 0 ok, 1 usage or state error, 3 schema violation, 4 GitHub unreachable,
            5 ledger busy`;

const EXIT = { ok: 0, usage: 1, schema: 3, github: 4, busy: 5 };

const SCHEMA = JSON.parse(
  readFileSync(new URL('../schemas/ledger.schema.json', import.meta.url), 'utf8'),
);

/** The ledger on disk, or the ledger a command would write, doesn't match the schema (exit 3). */
class SchemaViolation extends Error {
  /**
   * @param {string} headline
   * @param {string[]} errors
   */
  constructor(headline, errors) {
    super(`${headline}\n  ${errors.join('\n  ')}`);
  }
}

/**
 * @typedef {{ dir: string, ledger: string, lock: string, journal: string }} Paths
 * @returns {Paths}
 */
function resolvePaths() {
  const dir = resolveFactoryDir();
  return {
    dir,
    ledger: join(dir, 'ledger.json'),
    lock: join(dir, 'ledger.lock'),
    journal: join(dir, 'runs.jsonl'),
  };
}

/** @returns {string} */
function now() {
  return process.env.FACTORY_NOW ?? new Date().toISOString();
}

/**
 * @param {string} text
 */
function print(text) {
  process.stdout.write(`${text}\n`);
}

/**
 * @param {string} path
 * @returns {Ledger}
 */
function readLedger(path) {
  if (!existsSync(path)) {
    throw new core.UsageError(
      `no ledger at ${path}; run \`ledger init\` for a new product, or \`ledger rebuild\` for one already on GitHub`,
    );
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new SchemaViolation(`${path} is not valid JSON:`, [String(err)]);
  }
}

/**
 * The current ledger, or null if there is none or it can't be parsed (rebuild then replaces it).
 * @param {string} path
 * @returns {Ledger | null}
 */
function readLedgerOrNull(path) {
  try {
    return existsSync(path) ? readLedger(path) : null;
  } catch {
    return null;
  }
}

/**
 * Validates `ledger`, writes it atomically and appends a journal line. Call inside the lock.
 * @param {Paths} paths
 * @param {Ledger} ledger
 * @param {string} op
 * @param {Record<string, unknown>} detail
 * @param {string} at
 */
function commit(paths, ledger, op, detail, at) {
  ledger.updatedAt = at;
  const errors = core.validateLedger(SCHEMA, ledger);
  if (errors.length > 0) {
    throw new SchemaViolation(
      `rejected "${op}": the result wouldn't match the schema, so nothing was written:`,
      errors,
    );
  }
  writeFileAtomic(paths.ledger, `${JSON.stringify(ledger, null, 2)}\n`);
  appendFileSync(paths.journal, `${JSON.stringify({ at, op, ...detail, stage: ledger.stage })}\n`);
}

/**
 * Applies `change` to the current ledger under the lock, then commits it. `change` returns
 * false when there is nothing to write.
 * @param {Paths} paths
 * @param {string} op
 * @param {Record<string, unknown>} detail
 * @param {(ledger: Ledger, at: string) => boolean | void} change
 * @returns {Ledger}
 */
function mutate(paths, op, detail, change) {
  if (!existsSync(paths.ledger)) readLedger(paths.ledger); // throws the "no ledger" message
  return withLock(
    paths.lock,
    () => {
      const ledger = readLedger(paths.ledger);
      const at = now();
      if (change(ledger, at) !== false) commit(paths, ledger, op, detail, at);
      return ledger;
    },
    { timeoutMs: Number(process.env.FACTORY_LOCK_TIMEOUT_MS ?? 10_000) },
  );
}

/**
 * @param {string[]} args
 * @param {import('node:util').ParseArgsOptionsConfig} options
 * @param {number} positionalCount
 * @returns {{ values: Record<string, string | boolean | undefined>, positionals: string[] }}
 */
function parse(args, options, positionalCount) {
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (err) {
    throw new core.UsageError(err instanceof Error ? err.message : String(err));
  }
  if (parsed.positionals.length !== positionalCount) {
    throw new core.UsageError(
      `expected ${positionalCount} argument(s), got ${parsed.positionals.length}\n${USAGE}`,
    );
  }
  return {
    values: /** @type {Record<string, string | boolean | undefined>} */ (parsed.values),
    positionals: parsed.positionals,
  };
}

/**
 * @param {unknown} value
 * @param {string} name
 * @param {{ allowZero?: boolean }} [options]
 * @returns {number}
 */
function wholeNumber(value, name, { allowZero = false } = {}) {
  const pattern = allowZero ? /^(0|[1-9]\d{0,8})$/ : /^[1-9]\d{0,8}$/;
  if (typeof value !== 'string' || !pattern.test(value)) {
    const kind = allowZero ? 'a whole number' : 'a positive whole number';
    throw new core.UsageError(`${name} must be ${kind}, got ${JSON.stringify(value ?? null)}`);
  }
  return Number(value);
}

/**
 * @param {unknown} value
 * @param {string} name
 * @returns {string}
 */
function required(value, name) {
  if (typeof value !== 'string' || value === '') throw new core.UsageError(`${name} is required`);
  return value;
}

/**
 * @param {unknown} root
 * @param {string} path dotted, e.g. gates.gate1.state or issues.0.number
 * @returns {unknown}
 */
function getPath(root, path) {
  /** @type {any} */
  let node = root;
  for (const part of path.split('.')) {
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, part)) return undefined;
    node = node[part];
  }
  return node;
}

const STRING = /** @type {const} */ ({ type: 'string' });
const FLAG = /** @type {const} */ ({ type: 'boolean' });

/**
 * @param {string[]} argv
 * @returns {number} exit code
 */
function main(argv) {
  const [command, ...rest] = argv;
  if (command === undefined || command === 'help' || command === '--help') {
    print(USAGE);
    return command === undefined ? EXIT.usage : EXIT.ok;
  }
  const paths = resolvePaths();

  switch (command) {
    case 'init': {
      const { values } = parse(rest, { product: STRING, repo: STRING, platforms: STRING }, 0);
      const product = required(values.product, '--product');
      const repo = required(values.repo, '--repo');
      const platforms = required(values.platforms, '--platforms')
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean);
      mkdirSync(paths.dir, { recursive: true });
      withLock(paths.lock, () => {
        if (existsSync(paths.ledger)) {
          throw new core.UsageError(`a ledger already exists at ${paths.ledger}`);
        }
        const at = now();
        commit(
          paths,
          core.createLedger({ product, repo, platforms }, at),
          'init',
          { product, repo },
          at,
        );
      });
      print(`ledger created: ${paths.ledger}`);
      return EXIT.ok;
    }

    case 'get': {
      const { values } = parse(rest, { field: STRING }, 0);
      const ledger = readLedger(paths.ledger);
      if (typeof values.field !== 'string') {
        print(JSON.stringify(ledger, null, 2));
        return EXIT.ok;
      }
      const value = getPath(ledger, values.field);
      print(
        value === undefined ? 'null' : typeof value === 'string' ? value : JSON.stringify(value),
      );
      return EXIT.ok;
    }

    case 'rebuild': {
      const { values } = parse(rest, { platforms: STRING, new: FLAG }, 0);
      const checkout = dirname(paths.dir);
      const platforms =
        typeof values.platforms === 'string'
          ? values.platforms
              .split(',')
              .map((name) => name.trim())
              .filter(Boolean)
          : (readProduct(checkout)?.platforms ??
            PLATFORMS.filter((name) => existsSync(join(checkout, 'apps', name))));
      // Read GitHub before taking the lock: the network can be slow.
      const github = fetchGitHubState(
        (args) => ghJson(args, { cwd: checkout }),
        (pr, repo) => readApproval(pr, repo, { cwd: checkout }),
      );
      const nothingOnGitHub =
        github.specPrs.length + github.releasePrs.length + github.issues.length === 0;
      if (nothingOnGitHub && !values.new && !existsSync(paths.ledger)) {
        const name = github.repo.nameWithOwner;
        // An existing repo that the factory was added to is at Define before it has a spec PR.
        const { state, next } = whereAdoption(name, { cwd: checkout });
        if (state === 'open' || state === 'closed')
          throw new core.UsageError(
            [next.text, next.url, next.command && `To start again: ${next.command}`]
              .filter(Boolean)
              .join(' '),
          );
        if (state !== 'merged' && state !== 'define')
          throw new core.UsageError(
            `GitHub shows no factory PRs or issues in ${name}, so this doesn't look like a factory product yet. /factory:start begins one; add --new to create an empty ledger anyway`,
          );
        // From before the merge, the checkout has no guard, and neither has a session that started in it.
        if (!existsSync(join(checkout, PRODUCT_FILE)))
          throw new core.UsageError(
            `The factory is in ${name} now, but this folder is from before that, so its guard isn't on here. Get the newest main (git switch main, then git pull), then start a new session here and run /factory:start --continue`,
          );
      }
      trackAllBranches(checkout);
      mkdirSync(paths.dir, { recursive: true });
      const ledger = withLock(paths.lock, () => {
        const previous = readLedgerOrNull(paths.ledger);
        const at = now();
        const rebuilt = rebuildLedger(github, previous, { platforms, now: at });
        commit(paths, rebuilt, 'rebuild', { issues: rebuilt.issues.length }, at);
        return rebuilt;
      });
      print(`ledger rebuilt from GitHub: stage ${ledger.stage}, ${ledger.issues.length} issue(s)`);
      return EXIT.ok;
    }

    case 'validate': {
      parse(rest, {}, 0);
      const errors = core.validateLedger(SCHEMA, readLedger(paths.ledger));
      if (errors.length > 0)
        throw new SchemaViolation(`${paths.ledger} doesn't match the schema:`, errors);
      print('ledger ok');
      return EXIT.ok;
    }

    case 'set-stage': {
      const [stage] = parse(rest, {}, 1).positionals;
      mutate(paths, 'set-stage', { to: stage }, (ledger) => void core.setStage(ledger, stage));
      print(`stage: ${stage}`);
      return EXIT.ok;
    }

    case 'gate': {
      const { values, positionals } = parse(rest, { pr: STRING }, 2);
      const [gate, state] = positionals;
      const pr = wholeNumber(values.pr, '--pr');
      const ledger = mutate(
        paths,
        'gate',
        { gate, state, pr },
        (current, at) => void core.setGate(current, gate, state, pr, at),
      );
      print(`${gate}: ${state} (PR #${pr}); stage: ${ledger.stage}`);
      return EXIT.ok;
    }

    case 'new-cycle': {
      parse(rest, {}, 0);
      mutate(paths, 'new-cycle', {}, (ledger) => {
        const { text } = nextAction(ledger);
        try {
          core.newCycle(ledger);
        } catch (err) {
          if (!(err instanceof core.UsageError)) throw err;
          throw new core.UsageError(`${err.message}. What's in progress: ${text}`);
        }
      });
      print('stage: gate1, with both gates open again');
      return EXIT.ok;
    }

    case 'issue': {
      const { values, positionals } = parse(rest, { pr: STRING, attempt: FLAG }, 2);
      const number = wholeNumber(positionals[0], 'issue number');
      const state = positionals[1];
      const pr = values.pr === undefined ? undefined : wholeNumber(values.pr, '--pr');
      const attempt = values.attempt === true;
      mutate(
        paths,
        'issue',
        { issue: number, state, pr, attempt },
        (ledger) => void core.upsertIssue(ledger, number, state, { pr, attempt }),
      );
      print(`issue #${number}: ${state}`);
      return EXIT.ok;
    }

    case 'run-start': {
      const { values, positionals } = parse(rest, { issues: STRING, limit: STRING }, 1);
      const [workflow] = positionals;
      const checkout = dirname(paths.dir);
      let id = '';
      if (workflow === 'build') {
        const issues = required(values.issues, '--issues')
          .split(',')
          .map((n) => wholeNumber(n, '--issues'));
        const limit = wholeNumber(values.limit, '--limit');
        // GitHub first: a run it doesn't know of would spend unseen. Not inside the lock, which
        // others would break if GitHub was slow.
        const current = readLedger(paths.ledger);
        const pr = current.gates.gate1?.pr;
        if (!pr) throw new core.UsageError('the ledger has no spec PR to record a Build run on');
        const last = lastBuildRun(current.repo, pr, checkout);
        const { id: next } = core.startRun(current, workflow, now(), last);
        const run = { id: next, issues, limit, used: null };
        const withdraw = recordStart(current.repo, pr, run, checkout);
        try {
          mutate(paths, 'run-start', { workflow, issues, limit }, (ledger, at) => {
            id = core.startRun(ledger, workflow, at, runNumber(next) - 1).id;
            if (id !== next) {
              throw new core.UsageError('another Build run started at the same time');
            }
          });
        } catch (err) {
          withdraw();
          throw err;
        }
      } else {
        if (values.issues !== undefined || values.limit !== undefined) {
          throw new core.UsageError('--issues and --limit are for `run-start build`');
        }
        mutate(paths, 'run-start', { workflow }, (ledger, at) => {
          id = core.startRun(ledger, workflow, at).id;
        });
      }
      print(id);
      return EXIT.ok;
    }

    case 'run-end': {
      const { values, positionals } = parse(rest, { 'agent-calls': STRING, note: STRING }, 2);
      const [id, status] = positionals;
      const agentCalls = wholeNumber(values['agent-calls'], '--agent-calls', { allowZero: true });
      const note = typeof values.note === 'string' ? values.note : '';
      if (runNumber(id)) {
        const current = core.endRun(readLedger(paths.ledger), id, status, agentCalls, note, now());
        const pr = current.gates.gate1?.pr;
        const checkout = dirname(paths.dir);
        // A run from before 0.11.0 has no comment.
        const recorded = pr && readRuns(current.repo, pr, checkout).find((run) => run.id === id);
        if (recorded) recordEnd(current.repo, recorded, agentCalls, checkout);
      }
      mutate(
        paths,
        'run-end',
        { id, status, agentCalls },
        (ledger, at) => void core.endRun(ledger, id, status, agentCalls, note, at),
      );
      print(`run ${id}: ${status}`);
      return EXIT.ok;
    }

    case 'release': {
      const [tag] = parse(rest, {}, 1).positionals;
      const ledger = mutate(
        paths,
        'release',
        { tag },
        (current) => void core.setRelease(current, tag),
      );
      print(`released ${tag}; stage: ${ledger.stage}`);
      return EXIT.ok;
    }

    case 'block': {
      const { values, positionals } = parse(rest, { issue: STRING }, 1);
      const [reason] = positionals;
      const issue = values.issue === undefined ? undefined : wholeNumber(values.issue, '--issue');
      mutate(
        paths,
        'block',
        { reason, issue },
        (ledger, at) => void core.block(ledger, reason, issue, at),
      );
      print(`blocked: ${reason}`);
      return EXIT.ok;
    }

    case 'unblock': {
      parse(rest, {}, 0);
      let changed = false;
      const ledger = mutate(paths, 'unblock', {}, (current) => {
        changed = core.unblock(current);
        return changed;
      });
      print(changed ? `unblocked; stage: ${ledger.stage}` : 'not blocked; nothing to do');
      return EXIT.ok;
    }

    default:
      throw new core.UsageError(`unknown command "${command}"\n${USAGE}`);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  if (err instanceof core.UsageError || err instanceof ProductError) {
    process.stderr.write(`ledger: ${err.message}\n`);
    process.exitCode = EXIT.usage;
  } else if (err instanceof SchemaViolation) {
    process.stderr.write(`ledger: ${err.message}\n`);
    process.exitCode = EXIT.schema;
  } else if (err instanceof GitHubUnavailableError) {
    process.stderr.write(`ledger: couldn't read GitHub, so nothing changed: ${err.message}\n`);
    process.exitCode = EXIT.github;
  } else if (err instanceof LockTimeoutError) {
    process.stderr.write(
      `ledger: busy, ${err.message}; try again, or delete the lock file if no factory command is running\n`,
    );
    process.exitCode = EXIT.busy;
  } else {
    process.stderr.write(
      `ledger: unexpected error: ${err instanceof Error ? err.stack : String(err)}\n`,
    );
    process.exitCode = EXIT.usage;
  }
}

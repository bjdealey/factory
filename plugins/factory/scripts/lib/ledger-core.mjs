// @ts-check
// Pure state transitions for the run ledger (SPEC-foundation). Each function takes a private
// copy of the ledger, changes it and returns it. The CLI in ../ledger.mjs does the locking,
// the schema validation, the atomic write and the journal line.

import { validate } from './schema.mjs';

/** @typedef {'define' | 'gate1' | 'build' | 'verify' | 'gate2' | 'released' | 'operate' | 'blocked'} Stage */
/** @typedef {'gate1' | 'gate2'} GateName */
/** @typedef {'pending' | 'passed'} GateState */
/** @typedef {{ pr: number, state: GateState, at: string | null }} Gate */
/** @typedef {{ number: number, state: string, pr?: number | null, attempts?: number }} Issue */
/** @typedef {{ id: string, workflow: string, startedAt: string, endedAt: string | null, status: string, agentCalls: number, note: string }} Run */
/** @typedef {{ reason: string, since: string, issue: number | null, resumeStage: Stage }} Blocked */
/**
 * @typedef {{
 *   schemaVersion: 1, product: string, repo: string, platforms: string[], stage: Stage,
 *   gates: { gate1?: Gate, gate2?: Gate }, issues: Issue[],
 *   release?: { version: string, tag: string } | null,
 *   runs?: Run[], blocked?: Blocked | null, updatedAt: string
 * }} Ledger
 */

/** Malformed arguments, or a request the ledger can't carry out in its current state (exit 1). */
export class UsageError extends Error {}

/** How many runs the ledger keeps. Older ones remain in runs.jsonl. */
export const MAX_RUNS = 100;

/** The stage each gate state moves the pipeline to. */
const GATE_STAGE = /** @type {const} */ ({
  gate1: { pending: 'gate1', passed: 'build' },
  // Merged isn't released: setRelease moves on, once release.yml has published it.
  gate2: { pending: 'gate2', passed: 'gate2' },
});
const RUN_END_STATUSES = ['ok', 'failed', 'interrupted'];
const WORKFLOW_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * @param {{ product: string, repo: string, platforms: string[] }} fields
 * @param {string} now
 * @returns {Ledger}
 */
export function createLedger({ product, repo, platforms }, now) {
  return {
    schemaVersion: 1,
    product,
    repo,
    platforms,
    stage: 'define',
    gates: {},
    issues: [],
    release: null,
    runs: [],
    blocked: null,
    updatedAt: now,
  };
}

/**
 * An unknown stage name is left for schema validation to reject (exit 3).
 * @param {Ledger} ledger
 * @param {string} stage
 * @returns {Ledger}
 */
export function setStage(ledger, stage) {
  if (stage === 'blocked') {
    throw new UsageError('use `ledger block "<reason>"` instead, so the reason is recorded');
  }
  if (ledger.blocked) {
    throw new UsageError(
      `the pipeline is blocked (${ledger.blocked.reason}); run \`ledger unblock\` first`,
    );
  }
  ledger.stage = /** @type {Stage} */ (stage);
  return ledger;
}

/**
 * Records a gate's state and moves the stage to match: gate1 pending → gate1, passed → build;
 * gate2 → gate2 until `setRelease`. A gate is a fact from GitHub, so it is recorded even
 * while blocked; then the stage to resume at changes instead.
 * @param {Ledger} ledger
 * @param {string} gate
 * @param {string} state
 * @param {number} pr
 * @param {string} now
 * @returns {Ledger}
 */
export function setGate(ledger, gate, state, pr, now) {
  if (gate !== 'gate1' && gate !== 'gate2') {
    throw new UsageError(`unknown gate "${gate}"; use gate1 or gate2`);
  }
  if (state !== 'pending' && state !== 'passed') {
    throw new UsageError(`unknown gate state "${state}"; use pending or passed`);
  }
  ledger.gates[gate] = { pr, state, at: now };
  const target = GATE_STAGE[gate][state];
  if (ledger.blocked) ledger.blocked.resumeStage = target;
  else ledger.stage = target;
  return ledger;
}

/**
 * Adds or updates issue `number`. `pr` is kept unless a new one is given; `attempt` counts one
 * more implementation attempt. An unknown state is left for schema validation to reject.
 * @param {Ledger} ledger
 * @param {number} number
 * @param {string} state
 * @param {{ pr?: number, attempt?: boolean }} [options]
 * @returns {Ledger}
 */
export function upsertIssue(ledger, number, state, { pr, attempt = false } = {}) {
  let issue = ledger.issues.find((candidate) => candidate.number === number);
  if (!issue) {
    issue = { number, state, pr: null, attempts: 0 };
    ledger.issues.push(issue);
    ledger.issues.sort((a, b) => a.number - b.number);
  }
  issue.state = state;
  if (pr !== undefined) issue.pr = pr;
  if (attempt) issue.attempts = (issue.attempts ?? 0) + 1;
  return ledger;
}

/**
 * Starts a run and returns its id, `<workflow>-<n>`. Only the latest MAX_RUNS are kept.
 * @param {Ledger} ledger
 * @param {string} workflow
 * @param {string} now
 * @param {number} [least] the highest run number used elsewhere, on another machine
 * @returns {{ ledger: Ledger, id: string }}
 */
export function startRun(ledger, workflow, now, least = 0) {
  if (!WORKFLOW_NAME.test(workflow)) {
    throw new UsageError(`workflow name "${workflow}" must be lower-case letters, digits and -`);
  }
  const runs = (ledger.runs ??= []);
  const prefix = `${workflow}-`;
  const latest = runs
    .filter((run) => run.workflow === workflow)
    .map((run) => Number(run.id.slice(prefix.length)))
    .reduce((max, n) => Math.max(max, n), least);
  const id = `${workflow}-${latest + 1}`;
  // One session runs a workflow at a time, so an earlier run still marked running was cut off
  // (its session was killed or closed) before it could record an end (CP6).
  for (const run of runs) {
    if (run.workflow === workflow && run.status === 'running') {
      Object.assign(run, {
        status: 'interrupted',
        endedAt: now,
        note: `no end was recorded: ${id} started after it`,
      });
    }
  }
  runs.push({
    id,
    workflow,
    startedAt: now,
    endedAt: null,
    status: 'running',
    agentCalls: 0,
    note: '',
  });
  if (runs.length > MAX_RUNS) runs.splice(0, runs.length - MAX_RUNS);
  return { ledger, id };
}

/**
 * @param {Ledger} ledger
 * @param {string} id
 * @param {string} status
 * @param {number} agentCalls
 * @param {string} note
 * @param {string} now
 * @returns {Ledger}
 */
export function endRun(ledger, id, status, agentCalls, note, now) {
  if (!RUN_END_STATUSES.includes(status)) {
    throw new UsageError(`run status "${status}" must be one of ${RUN_END_STATUSES.join(', ')}`);
  }
  const run = ledger.runs?.find((candidate) => candidate.id === id);
  if (!run) throw new UsageError(`no run "${id}"; use the id that \`ledger run-start\` printed`);
  if (run.status !== 'running') throw new UsageError(`run ${id} already ended (${run.status})`);
  Object.assign(run, { status, endedAt: now, agentCalls, note });
  return ledger;
}

/**
 * Marks the pipeline blocked, remembering the stage to return to. Blocking again only updates
 * the reason (and the issue, if given).
 * @param {Ledger} ledger
 * @param {string} reason
 * @param {number | undefined} issue
 * @param {string} now
 * @returns {Ledger}
 */
export function block(ledger, reason, issue, now) {
  if (!reason.trim()) throw new UsageError('give a reason: ledger block "<what needs doing>"');
  if (ledger.blocked) {
    ledger.blocked.reason = reason;
    if (issue !== undefined) ledger.blocked.issue = issue;
    return ledger;
  }
  ledger.blocked = { reason, since: now, issue: issue ?? null, resumeStage: ledger.stage };
  ledger.stage = 'blocked';
  return ledger;
}

/**
 * Records a published release (`v<x.y.z>`) and moves on to Operate (SPEC-verify, after Gate 2).
 * While blocked, Operate becomes the stage to resume at instead. A hotfix released while a feature
 * is on its way leaves the stage alone, also while its release PR waits for Gate 2.
 * @param {Ledger} ledger
 * @param {string} tag
 * @returns {Ledger}
 */
export function setRelease(ledger, tag) {
  const m = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag);
  if (!m) throw new UsageError(`"${tag}" isn't a release tag like v1.2.3`);
  ledger.release = { version: m[1], tag };
  const stage = ledger.blocked?.resumeStage ?? ledger.stage;
  if (!['gate2', 'released', 'operate'].includes(stage)) return ledger;
  if (stage === 'gate2' && ledger.gates.gate2?.state !== 'passed') return ledger;
  if (ledger.blocked) ledger.blocked.resumeStage = 'operate';
  else ledger.stage = 'operate';
  return ledger;
}

/**
 * Starts a feature's cycle on a released product: both gates are open again. Never `define`, the
 * stage in which the guard lets Claude edit a product's Claude settings.
 * @param {Ledger} ledger
 * @returns {Ledger}
 */
export function newCycle(ledger) {
  if (ledger.stage !== 'released' && ledger.stage !== 'operate') {
    throw new UsageError(`the product is at stage "${ledger.stage}", so nothing changed`);
  }
  ledger.stage = 'gate1';
  ledger.gates = {};
  return ledger;
}

/**
 * Returns to the stage held before `block`. Returns false, changing nothing, if not blocked.
 * @param {Ledger} ledger
 * @returns {boolean}
 */
export function unblock(ledger) {
  if (!ledger.blocked) return false;
  ledger.stage = ledger.blocked.resumeStage;
  ledger.blocked = null;
  return true;
}

/**
 * Schema errors first; if there are none, the rules a JSON Schema can't express.
 * @param {import('./schema.mjs').Schema} schema
 * @param {unknown} value
 * @returns {string[]}
 */
export function validateLedger(schema, value) {
  const errors = validate(schema, value);
  return errors.length > 0 ? errors : checkInvariants(/** @type {Ledger} */ (value));
}

/**
 * @param {Ledger} ledger
 * @returns {string[]}
 */
export function checkInvariants(ledger) {
  const errors = [];
  if ((ledger.stage === 'blocked') !== Boolean(ledger.blocked)) {
    errors.push('/stage: is "blocked" exactly when /blocked is set');
  }
  const numbers = ledger.issues.map((issue) => issue.number);
  if (new Set(numbers).size !== numbers.length)
    errors.push('/issues: issue numbers must be unique');
  const ids = (ledger.runs ?? []).map((run) => run.id);
  if (new Set(ids).size !== ids.length) errors.push('/runs: run ids must be unique');
  return errors;
}

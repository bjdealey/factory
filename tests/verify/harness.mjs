// @ts-check
// Runs workflows/verify.js the way the Workflow tool does (an async function body with agent,
// parallel, phase, log and args in scope), with stub agents.
import { readFileSync } from 'node:fs';
import { WORKFLOWS } from '../../scripts/gen-workflows.mjs';

const FILE = WORKFLOWS.find((path) => path.replace(/\\/g, '/').endsWith('workflows/verify.js'));
if (!FILE) throw new Error('gen-workflows.mjs no longer lists workflows/verify.js');
const SOURCE = readFileSync(FILE, 'utf8');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const script = new AsyncFunction(
  'agent',
  'parallel',
  'pipeline',
  'phase',
  'log',
  'args',
  'budget',
  SOURCE.replace(/^export const meta =/m, 'const meta ='),
);

export const STAGING = 'https://app-staging.example.test';

/**
 * A blocking finding as a check returns it.
 * @param {Record<string, any>} [extra]
 * @returns {any}
 */
export const finding = (extra = {}) => ({
  title: 'Export button throws on an empty screen',
  problem: 'The E2E test "exports an empty screen" fails: the export handler throws.',
  fix: 'Handle a screen with no components in the export handler.',
  fixBy: 'build',
  risk: 'medium',
  area: 'web',
  verify: 'pnpm e2e -g "exports an empty screen"',
  files: ['apps/web/src/export.ts'],
  ...extra,
});

/**
 * @typedef {object} Call
 * @property {string} check the check's id, or 'release'
 * @property {number} attempt 1 for a check's first call
 * @property {string} prompt
 * @property {Record<string, any>} opts
 */

/**
 * Runs of a web product that together use every prompt, and what a run did but for its schemas:
 * tests/fixtures/web-verify-0.11.3.json holds what 0.11.3 did.
 */
export async function webRuns() {
  const release = {
    ...{ previousTag: 'v0.1.0', migrations: ['apps/api/migrations/2.sql'], devtools: true },
    ...{ loop: 1, ciUrl: 'https://example.test/ci', warnings: ['sentry: not tested'] },
  };
  const found = (/** @type {Call} */ call) =>
    ['e2e', 'docs'].includes(call.check)
      ? { blocking: [finding()], warnings: ['slow'], evidence: [] }
      : undefined;
  return recorded([await runVerify(), await runVerify(release), await runVerify(release, found)]);
}

/** The same for a mobile product: tests/fixtures/mobile-verify-0.12.1.json holds what 0.12.1 did, recorded with the verify.js of 95a497e. */
export async function mobileRuns() {
  const flows = [
    { platform: 'ios', name: 'home', ok: true, screens: ['home'], errors: 0 },
    { platform: 'android', name: 'home', ok: false, screens: ['home', 'player'], errors: 2 },
  ];
  const url = 'https://github.com/o/r/actions/runs/7';
  const app = { platform: 'mobile', stagingUrl: undefined, preview: { url, flows } };
  const clean = flows.map((flow) => ({ ...flow, ok: true, errors: 0 }));
  const later = { ...{ previousTag: 'v0.1.0', migrations: ['a.sql'] }, loop: 1, warnings: ['x'] };
  return recorded([
    await runVerify({ ...app, preview: { url, flows: clean } }),
    await runVerify({ ...app, ...later }),
    await runVerify({ ...app, ...later }, (call) =>
      ['e2e', 'docs'].includes(call.check)
        ? { blocking: [finding({ area: 'mobile' })], warnings: ['slow'], evidence: [] }
        : undefined,
    ),
  ]);
}

/** @param {Awaited<ReturnType<typeof runVerify>>[]} runs */
function recorded(runs) {
  return runs.map(({ result, calls, logs }) => ({
    result,
    logs,
    calls: calls.map(({ check, prompt, opts: { schema, ...opts } }) => ({
      ...{ check, prompt, opts },
      returns: schema.required,
    })),
  }));
}

/** @param {Call} call */
function defaults(call) {
  if (call.check === 'release') {
    return { version: '0.1.0', pr: 50, notes: [] };
  }
  if (call.check === 'group findings') return { groups: [] }; // ignored: filed one by one
  return {
    blocking: [],
    warnings: [],
    evidence: [{ label: call.check, detail: 'passed', url: '' }],
  };
}

/**
 * Runs verify.js. `respond` overrides a stub agent's answer: return undefined for the default.
 * @param {Record<string, any>} [args]
 * @param {(call: Call) => any} [respond]
 */
export async function runVerify(args = {}, respond = () => undefined) {
  /** @type {Call[]} */
  const calls = [];
  /** @type {string[]} */
  const logs = [];
  /** @type {Map<string, number>} */
  const seen = new Map();
  let started = 0;
  let maxStartedBeforeFirstAnswer = 0;
  let answered = 0;
  /** @param {string} prompt @param {Record<string, any>} opts */
  const agent = async (prompt, opts) => {
    const check =
      opts.label === 'version bump'
        ? 'release'
        : String(opts.label)
            .replace(/ \(again\)$/, '')
            .trim();
    const attempt = (seen.get(check) ?? 0) + 1;
    seen.set(check, attempt);
    /** @type {Call} */
    const call = { check, attempt, prompt, opts };
    calls.push(call);
    started += 1;
    if (answered === 0) maxStartedBeforeFirstAnswer = started;
    await new Promise((resolve) => setTimeout(resolve, 1));
    answered += 1;
    const answer = respond(call);
    return answer === undefined ? defaults(call) : answer;
  };
  /** @param {(() => Promise<any>)[]} thunks */
  const parallel = (thunks) =>
    Promise.all(
      thunks.map((thunk) =>
        Promise.resolve()
          .then(thunk)
          .catch(() => null),
      ),
    );
  const result = await script(
    agent,
    parallel,
    undefined,
    () => {},
    (/** @type {string} */ m) => logs.push(m),
    {
      repo: 'o/r',
      plugin: '/plugins/factory/',
      stagingUrl: STAGING,
      sha: 'abc1234def',
      previousTag: '',
      // verify-plan.mjs gives the two together. A test of what is missing says `controls: undefined`.
      ...('design' in args ? { controls: [] } : {}),
      ...args,
    },
    { total: null },
  );
  return { result, calls, logs, maxStartedBeforeFirstAnswer };
}

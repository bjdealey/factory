// @ts-check
// T39–T40: workflows/build.js run with stub agents. The script is compiled the way the Workflow
// tool runs it (an async function body with agent, parallel, log and args in scope).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { leastCalls } from '../../plugins/factory/scripts/lib/waves.mjs';
import { BUILD_JS } from '../../scripts/gen-workflows.mjs';

const SOURCE = readFileSync(BUILD_JS, 'utf8');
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

/**
 * @typedef {object} Call
 * @property {number} n the issue number
 * @property {'implement' | 'fix' | 'review' | 'merge' | 'block'} kind
 * @property {string} lens a reviewer's lens, else ''
 * @property {number} attempt 1 for the first call of this kind (and lens) for this issue
 * @property {string} prompt
 * @property {Record<string, any>} opts
 */

/** @param {Call} call */
function defaults(call) {
  const pr = 100 + call.n;
  switch (call.kind) {
    case 'implement':
      return { status: 'opened', pr, branch: `feat/${call.n}`, summary: 'built', newIssues: [] };
    case 'fix':
      return { status: 'pushed', pr, branch: `feat/${call.n}`, summary: 'fixed', newIssues: [] };
    case 'review':
      return { blocking: [], nits: [], summary: 'fine' };
    case 'merge':
      return { state: 'merged', detail: 'merged' };
    default:
      return { ok: true, detail: `blocked #${call.n}` };
  }
}

/**
 * Runs build.js. `respond` overrides the stub agents: return undefined for the default answer.
 * @param {Record<string, any>} args
 * @param {(call: Call) => any} [respond]
 * @param {{ delay?: number }} [options]
 */
async function run(args, respond = () => undefined, { delay = 0 } = {}) {
  /** @type {Call[]} */
  const calls = [];
  /** @type {string[]} */
  const logs = [];
  /** @type {Map<string, number>} */
  const seen = new Map();
  let active = 0;
  let maxActive = 0;
  /** @param {string} prompt @param {Record<string, any>} opts */
  const agent = async (prompt, opts) => {
    const n = Number(
      (/Issue #(\d+)|block-issue\.mjs" (\d+)/.exec(prompt) ?? []).slice(1).find(Boolean),
    );
    const kind =
      opts.agentType === 'factory:implementer'
        ? prompt.includes('Mode: fix')
          ? 'fix'
          : 'implement'
        : opts.agentType === 'factory:reviewer'
          ? 'review'
          : opts.agentType === 'factory:fixer'
            ? 'merge'
            : 'block';
    const lens = kind === 'review' ? (/review: (\w+)/.exec(opts.label)?.[1] ?? '') : '';
    const key = `${n}/${kind}/${lens}`;
    const attempt = (seen.get(key) ?? 0) + 1;
    seen.set(key, attempt);
    /** @type {Call} */
    const call = { n, kind, lens, attempt, prompt, opts };
    calls.push(call);
    if (kind === 'implement') maxActive = Math.max(maxActive, ++active);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (kind === 'implement') active -= 1;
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
      maxAgentCalls: 160,
      ...args,
    },
    { total: null },
  );
  return { result, calls, logs, maxActive };
}

/** @param {number} number @param {Record<string, any>} [extra] */
const issue = (number, extra = {}) => ({
  number,
  dependsOn: [],
  risk: 'medium',
  areas: ['api'],
  ...extra,
});
/** @param {Call[]} calls @param {Partial<Call>} match */
const count = (calls, match) =>
  calls.filter((c) =>
    Object.entries(match).every(([k, v]) => c[/** @type {keyof Call} */ (k)] === v),
  ).length;

describe('build.js, the script itself', () => {
  it('has a literal meta and none of what a workflow script cannot use', () => {
    assert.match(SOURCE, /^export const meta = \{\n {2}name: 'build-workflow',/);
    for (const banned of ['Date.now(', 'Math.random(', 'new Date()', 'require(', /^import /m]) {
      assert.ok(
        typeof banned === 'string' ? !SOURCE.includes(banned) : !banned.test(SOURCE),
        `build.js uses ${banned}`,
      );
    }
  });

  it('refuses to start without repo, plugin and issues', async () => {
    const issues = [issue(1)];
    const needs = /needs args \{repo, plugin, issues, maxAgentCalls\}/;
    await assert.rejects(run({ issues, repo: undefined }), needs);
    for (const maxAgentCalls of [undefined, 0, '40', 1.5])
      await assert.rejects(run({ issues, maxAgentCalls }), needs, `${maxAgentCalls}`);
  });
});

describe('build.js, a run', () => {
  it('builds issues in dependency order: a dependent starts only after its dependency merges', async () => {
    const { result, calls } = await run({
      issues: [issue(2, { dependsOn: [1] }), issue(1), issue(3)],
    });
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.done.map((/** @type {any} */ d) => d.number).sort(), [1, 2, 3]);
    const merged1 = calls.findIndex((c) => c.n === 1 && c.kind === 'merge');
    const started2 = calls.findIndex((c) => c.n === 2 && c.kind === 'implement');
    assert.ok(merged1 >= 0 && started2 > merged1, 'issue 2 started before issue 1 merged');
    assert.equal(result.agentCalls, calls.length);
    assert.equal(result.agentCalls, 12, 'medium risk: implement, two reviewers, merge');
  });

  it('passes each agent its named type, worktree isolation and model', async () => {
    const { calls } = await run({ issues: [issue(1)] });
    const implement = calls.find((c) => c.kind === 'implement');
    assert.equal(implement?.opts.isolation, 'worktree');
    assert.ok(implement?.opts.schema);
    assert.match(
      implement?.prompt ?? '',
      /Repo: o\/r\. The factory plugin's folder .*: \/plugins\/factory\n/,
    );
    assert.match(implement?.prompt ?? '', /\nPR title: feat: {2}\(#1\)$/);
    const review = calls.find((c) => c.kind === 'review');
    assert.equal(review?.opts.isolation, undefined, 'reviewers only read');
    assert.equal(review?.opts.model, 'sonnet');
    assert.deepEqual(review?.opts.schema.required, ['blocking', 'nits', 'summary']);
    assert.equal(calls.find((c) => c.kind === 'merge')?.opts.isolation, 'worktree');
  });

  it("titles each PR with the issue's conventional-commit type (T36)", async () => {
    const { calls } = await run({
      issues: [
        issue(1, { title: 'Filter by tag', kind: 'feat' }),
        issue(2, { title: 'No Sentry release', kind: 'fix' }),
        issue(3, { title: 'Odd "$(x)"', kind: 'chore' }),
      ],
    });
    const titles = calls
      .filter((c) => c.kind === 'implement')
      .map((c) => /\nPR title: (.*)$/.exec(c.prompt)?.[1])
      .sort();
    assert.deepEqual(titles, [
      'feat: Filter by tag (#1)',
      "feat: Odd ''(x)' (#3)",
      'fix: No Sentry release (#2)',
    ]);
    const subjects = calls
      .filter((c) => c.kind === 'merge')
      .map((c) => /\nMerge subject: (.*)$/.exec(c.prompt)?.[1])
      .sort();
    assert.deepEqual(subjects, [
      'feat: Filter by tag (#1) (#101)',
      "feat: Odd ''(x)' (#3) (#103)",
      'fix: No Sentry release (#2) (#102)',
    ]);
  });

  it('sizes the review panel by risk, with an Opus lead and accessibility for high-risk issues with screens', async () => {
    const { calls } = await run({
      issues: [
        issue(1, { risk: 'low' }),
        issue(2, { risk: 'medium' }),
        issue(3, { risk: 'high', areas: ['web'] }),
        issue(4, { risk: 'high', areas: ['api'] }),
        issue(5, { risk: 'high', areas: ['mobile', 'shared'] }),
        issue(6, { risk: 'medium', areas: ['mobile'] }),
        issue(7, { risk: 'high', areas: ['extension'] }),
        issue(8, { risk: 'low', areas: ['extension'] }),
      ],
    });
    /** @param {number} n */
    const lenses = (n) =>
      calls
        .filter((c) => c.n === n && c.kind === 'review')
        .map((c) => c.lens)
        .sort();
    assert.deepEqual(lenses(1), ['quality']);
    assert.deepEqual(lenses(2), ['quality', 'security']);
    assert.deepEqual(lenses(3), ['accessibility', 'lead', 'performance', 'security']);
    assert.deepEqual(lenses(4), ['lead', 'performance', 'security']);
    assert.deepEqual(lenses(5), lenses(3));
    assert.deepEqual(lenses(6), lenses(2));
    assert.deepEqual(lenses(7), lenses(3));
    assert.deepEqual(lenses(8), lenses(1));
    assert.equal(calls.find((c) => c.lens === 'lead')?.opts.model, 'opus');
    assert.match(
      calls.find((c) => c.lens === 'lead')?.prompt ?? '',
      /constraint-driven-development/,
    );
  });

  it('fixes blocking findings, then re-reviews only with the reviewer that blocked', async () => {
    const finding = { file: 'src/a.ts', line: 3, problem: 'no input check.', fix: 'Validate it.' };
    const { result, calls } = await run({ issues: [issue(1)] }, (c) =>
      c.kind === 'review' && c.lens === 'security' && c.attempt === 1
        ? { blocking: [finding], nits: [], summary: 'one problem' }
        : undefined,
    );
    assert.equal(result.status, 'ok');
    const fix = calls.find((c) => c.kind === 'fix');
    assert.match(fix?.prompt ?? '', /1\. src\/a\.ts:3: no input check\. Fix: Validate it\./);
    assert.equal(count(calls, { kind: 'review', lens: 'security' }), 2);
    assert.equal(count(calls, { kind: 'review', lens: 'quality' }), 1);
  });

  /** A review with `n` blocking findings. */
  const blocks = (n = 1, problem = 'wrong') => ({
    blocking: Array.from({ length: n }, (_, k) => ({
      file: 'src/a.ts',
      line: k + 1,
      problem,
      fix: 'right',
    })),
    nits: [],
    summary: 'no',
  });
  /** The order of an issue's calls from its first review on. @param {Call[]} calls */
  const order = (calls) => calls.map((c) => c.lens || c.kind).slice(1);

  it('fixes a second time when the second review blocks, and merges when the third is clean', async () => {
    const { result, calls } = await run({ issues: [issue(1, { risk: 'low' })] }, (c) =>
      c.kind === 'review' && c.attempt < 3 ? blocks() : undefined,
    );
    assert.equal(result.status, 'ok');
    assert.deepEqual(order(calls), ['quality', 'fix', 'quality', 'fix', 'quality', 'merge']);
    const [first, second] = calls.filter((c) => c.kind === 'fix');
    assert.match(first.prompt, /attempt 1 of 2\.\n/);
    assert.match(second.prompt, /attempt 2 of 2\.\n/);
  });

  it('blocks an issue whose last review still has findings, and names them', async () => {
    const { result, calls } = await run({ issues: [issue(1)] }, (c) =>
      c.kind === 'review' && c.lens === 'quality' ? blocks(2) : undefined,
    );
    assert.equal(result.status, 'blocked');
    assert.equal(result.blocked[0].phase, 'review');
    assert.equal(
      result.blocked[0].reason,
      '2 blocking finding(s) left after 2 fix attempt(s): src/a.ts:1: wrong; src/a.ts:2: wrong',
    );
    assert.equal(count(calls, { kind: 'review', lens: 'quality' }), 3);
    assert.equal(count(calls, { kind: 'review', lens: 'security' }), 1);
    assert.equal(count(calls, { kind: 'fix' }), 2);
    assert.equal(count(calls, { kind: 'merge' }), 0, 'never merges past a blocking finding');
  });

  it('lists 10 findings of 150 characters, whole in the block command, and counts the rest', async () => {
    const { result, calls } = await run({ issues: [issue(1, { risk: 'low' })] }, (c) =>
      c.kind === 'review' ? blocks(12, `bad\n${'x'.repeat(400)}`) : undefined,
    );
    const { reason } = result.blocked[0];
    assert.match(
      reason,
      /^12 blocking finding\(s\) left after 2 fix attempt\(s\): src\/a\.ts:1: bad x/,
    );
    assert.match(reason, /; and 2 more$/);
    const entries = reason.split('attempt(s): ')[1].split('; ').slice(0, -1);
    assert.deepEqual(
      entries.map((/** @type {string} */ e) => e.length),
      Array(10).fill(150),
    );
    assert.ok(calls.find((c) => c.kind === 'block')?.prompt.includes(`--reason "${reason}"`));
  });

  it("doesn't start a later review round it can't afford whole", async () => {
    // Implement, two reviewers and a fix, with a merge and a block record reserved: one call left.
    const { result, calls } = await run({ issues: [issue(1)], maxAgentCalls: 7 }, (c) =>
      c.kind === 'review' ? blocks() : undefined,
    );
    assert.equal(result.status, 'interrupted');
    assert.deepEqual(order(calls), ['quality', 'security', 'fix']);
  });

  it("keeps a finding's own text from acting in a shell or on GitHub", async () => {
    const { result, calls } = await run({ issues: [issue(1, { risk: 'low' })] }, (c) =>
      c.kind === 'review' ? blocks(1, 'no @ts-ignore "; $(x) `y` \\') : undefined,
    );
    assert.match(result.blocked[0].reason, /no @ ts-ignore/);
    const prompt = calls.find((c) => c.kind === 'block')?.prompt ?? '';
    assert.match(prompt, /--reason "[^"`$\\]*no @ ts-ignore '; '\(x\) 'y' '" --action /);
  });

  it('tries again after a failed or crashed fix, told what it said, before another review', async () => {
    const failed = {
      status: 'failed',
      pr: 101,
      branch: '',
      summary: 'push refused',
      newIssues: [],
    };
    for (const [answer, said] of /** @type {const} */ ([
      [failed, /attempt 2 of 2\. The previous attempt failed and said: push refused/],
      [null, /attempt 2 of 2\. .*said: the implementer stopped without a result/],
    ])) {
      const { result, calls } = await run({ issues: [issue(1, { risk: 'low' })] }, (c) =>
        c.attempt > 1
          ? undefined
          : c.kind === 'review'
            ? blocks()
            : c.kind === 'fix'
              ? answer
              : undefined,
      );
      assert.equal(result.status, 'ok');
      assert.deepEqual(order(calls), ['quality', 'fix', 'fix', 'quality', 'merge']);
      assert.match(calls.filter((c) => c.kind === 'fix')[1].prompt, said);
    }
  });

  it('blocks when no fix attempt is left, with the findings and what the last one said', async () => {
    const failed = {
      status: 'failed',
      pr: 101,
      branch: '',
      summary: '@octocat: push refused',
      newIssues: [],
    };
    const never = await run({ issues: [issue(1, { risk: 'low' })] }, (c) =>
      c.kind === 'review' ? blocks() : c.kind === 'fix' ? failed : undefined,
    );
    assert.deepEqual(order(never.calls), ['quality', 'fix', 'fix', 'block']);
    assert.match(
      never.result.blocked[0].reason,
      /^1 blocking finding\(s\) left after 2 fix attempt/,
    );
    assert.match(
      never.result.blocked[0].action,
      /factory:ready again\. The last fix .*: @ octocat: push refused$/,
    );

    // One failed, one pushed and reviewed: a round is left, but no attempt.
    const used = await run({ issues: [issue(1, { risk: 'low' })] }, (c) =>
      c.kind === 'review' ? blocks() : c.kind === 'fix' && c.attempt === 1 ? failed : undefined,
    );
    assert.deepEqual(order(used.calls), ['quality', 'fix', 'fix', 'quality', 'block']);
    assert.doesNotMatch(used.result.blocked[0].action, /The last fix/);
  });

  it('spends a round but no fix on crashed reviewers, and asks only those again', async () => {
    const once = await run({ issues: [issue(1)] }, (c) =>
      c.lens === 'security' && c.attempt === 1 ? null : undefined,
    );
    assert.equal(once.result.status, 'ok');
    assert.deepEqual(order(once.calls), ['quality', 'security', 'security', 'merge']);

    const mixed = await run({ issues: [issue(1)] }, (c) =>
      c.attempt > 1
        ? undefined
        : c.lens === 'quality'
          ? blocks()
          : c.lens === 'security'
            ? null
            : undefined,
    );
    assert.equal(mixed.result.status, 'ok');
    assert.equal(count(mixed.calls, { lens: 'security' }), 2);
    assert.equal(count(mixed.calls, { lens: 'quality' }), 2);

    const always = await run({ issues: [issue(1)] }, (c) =>
      c.lens === 'security' ? null : undefined,
    );
    assert.equal(count(always.calls, { lens: 'security' }), 3);
    assert.equal(count(always.calls, { kind: 'fix' }), 0);
    assert.equal(always.result.blocked[0].reason, 'a reviewer failed in each of 3 round(s)');

    const later = await run({ issues: [issue(1, { risk: 'low' })] }, (c) =>
      c.kind !== 'review' ? undefined : c.attempt === 1 ? blocks() : null,
    );
    assert.match(later.result.blocked[0].reason, /^a reviewer failed in the last of 3 round/);
    assert.match(later.result.blocked[0].action, /a reviewer agent failed\. Fix that/);
  });

  it('ends interrupted when the budget runs out at any fix or later review', async () => {
    // Low risk: implement, review, fix, review, fix, review. Two calls stay reserved for the merge
    // and a block record.
    for (const [maxAgentCalls, where] of /** @type {const} */ ([
      [4, /while fixing findings/],
      [5, /during review/],
      [6, /while fixing findings/],
      [7, /during review/],
    ])) {
      const { result, calls } = await run(
        { issues: [issue(1, { risk: 'low' })], maxAgentCalls },
        (c) => (c.kind === 'review' ? blocks() : undefined),
      );
      assert.equal(result.status, 'interrupted');
      assert.match(result.unfinished[0].reason, where);
      assert.equal(result.unfinished[0].pr, 101);
      assert.equal(calls.length, maxAgentCalls - 2);
    }
  });

  it('retries a red CI and merges once it is green', async () => {
    const { result, calls } = await run({ issues: [issue(1)] }, (c) =>
      c.kind === 'merge' && c.attempt === 1 ? { state: 'red', detail: 'lint failed' } : undefined,
    );
    assert.equal(result.status, 'ok');
    const second = calls.filter((c) => c.kind === 'merge')[1];
    assert.match(second?.prompt ?? '', /attempt 2 of 3\. The previous attempt said: lint failed/);
  });

  it('blocks an issue when CI attempts run out, skips its dependents and carries on with the rest', async () => {
    const { result, calls } = await run(
      { issues: [issue(1), issue(2, { dependsOn: [1] }), issue(3, { dependsOn: [2] }), issue(4)] },
      (c) => (c.n === 1 && c.kind === 'merge' ? { state: 'red', detail: 'tests fail' } : undefined),
    );
    assert.equal(result.status, 'blocked');
    assert.equal(count(calls, { n: 1, kind: 'merge' }), 3);
    assert.deepEqual(result.blocked, [
      {
        number: 1,
        pr: 101,
        phase: 'ci',
        reason: 'CI was still red after 3 attempt(s): tests fail',
        action:
          "Fix PR #101's failing check (or run /autofix-pr on it), then label #1 factory:ready again.",
        recorded: true,
      },
    ]);
    assert.deepEqual(result.skipped, [
      { number: 2, reason: 'blocked: dependency #1' },
      { number: 3, reason: 'blocked: dependency #1' },
    ]);
    assert.deepEqual(result.done, [{ number: 4, pr: 104, nits: 0 }]);
    const record = calls.find((c) => c.kind === 'block');
    assert.equal(record?.opts.model, 'haiku');
    assert.match(
      record?.prompt ?? '',
      /node "\/plugins\/factory\/scripts\/block-issue\.mjs" 1 --repo o\/r --phase ci --pr 101 --reason "CI was still red after 3 attempt\(s\): tests fail" --action "Fix PR #101's/,
    );
  });

  it("doesn't blame the checks when the fixer couldn't merge for another reason", async () => {
    const { result } = await run({ issues: [issue(1)] }, (c) =>
      c.kind === 'merge' ? { state: 'error', detail: 'GitHub answered HTTP 502' } : undefined,
    );
    assert.equal(
      result.blocked[0].reason,
      "PR #101 couldn't be merged after 3 attempt(s), and its checks aren't the reason: GitHub answered HTTP 502",
    );
    assert.doesNotMatch(result.blocked[0].action, /failing check/);
    assert.match(result.blocked[0].action, /label #1 factory:ready again/);
  });

  it('still names the red check when a later attempt failed for another reason', async () => {
    const { result } = await run({ issues: [issue(1)] }, (c) => {
      if (c.kind !== 'merge') return undefined;
      return c.attempt < 3
        ? { state: 'red', detail: '3 tests fail' }
        : { state: 'error', detail: 'GitHub answered HTTP 502' };
    });
    assert.equal(result.blocked[0].reason, 'CI was still red after 3 attempt(s): 3 tests fail');
    assert.match(result.blocked[0].action, /failing check/);
  });

  it('counts an agent that dies as a failed attempt', async () => {
    const { result, calls } = await run({ issues: [issue(1)] }, (c) =>
      c.kind === 'implement' ? null : undefined,
    );
    assert.equal(count(calls, { kind: 'implement' }), 2);
    assert.equal(result.blocked[0].phase, 'implement');
    assert.match(
      result.blocked[0].reason,
      /the implementer agent failed in all 2 attempts without a result \(it returned nothing\), so #1 itself was never tried/,
    );
    assert.equal(result.blocked[0].pr, 0);
  });

  it('blames the agent, not the issue, when every attempt crashed, and says what it said (T36)', async () => {
    const { result } = await run({ issues: [issue(1)] }, (c) => {
      if (c.kind === 'implement') throw new Error("fatal: '$GIT_DIR' too big");
      return undefined;
    });
    const [blocked] = result.blocked;
    assert.match(blocked.reason, /without a result \(fatal: '\$GIT_DIR' too big\)/);
    assert.match(blocked.action, /^Nothing in #1 needs changing: /);
    assert.doesNotMatch(blocked.action, /acceptance criteria/);
  });

  it('keeps the issue to blame when an attempt did answer', async () => {
    let attempt = 0;
    const { result } = await run({ issues: [issue(1)] }, (c) => {
      if (c.kind !== 'implement') return undefined;
      attempt += 1;
      if (attempt === 1) throw new Error('overloaded');
      return { status: 'failed', pr: 0, branch: '', summary: 'Verify still fails', newIssues: [] };
    });
    assert.match(
      result.blocked[0].reason,
      /couldn't make Verify pass in 2 attempts: Verify still fails/,
    );
    assert.match(result.blocked[0].action, /acceptance criteria or Verify command achievable/);
  });

  it('gives a retry its own branch and what the last attempt found (CP6)', async () => {
    const { calls } = await run({ issues: [issue(44)] }, (c) =>
      c.kind === 'implement' && c.attempt === 1
        ? {
            status: 'failed',
            pr: 0,
            branch: 'feat/44-starter-todos',
            summary: 'todos.invalid never resolves, so Verify\'s curl fails; filed "#47"',
            newIssues: [],
          }
        : undefined,
    );
    const [first, second] = calls.filter((c) => c.kind === 'implement');
    assert.doesNotMatch(first.prompt, /attempt|branch/);
    assert.match(second.prompt, /attempt 2 of 2\. The previous attempt opened no PR and said: /);
    assert.match(second.prompt, /todos\.invalid never resolves.*filed '#47'/);
    assert.match(second.prompt, /not another agent at work/);
    assert.match(second.prompt, /on the branch feat\/44-starter-todos-2 instead/);
  });

  it('names a retry branch from the issue when the last attempt gave none', async () => {
    const { calls } = await run({ issues: [issue(5)] }, (c) => {
      if (c.kind === 'implement' && c.attempt === 1) throw new Error('overloaded');
      return undefined;
    });
    const second = calls.filter((c) => c.kind === 'implement')[1];
    assert.match(second.prompt, /opened no PR and said: the implementer stopped without a result/);
    assert.match(second.prompt, /on the branch feat\/5-<short-slug>-2 instead/);
  });

  it("blocks with every attempt's words, not just the last one's (CP6)", async () => {
    const { result, calls } = await run({ issues: [issue(44)] }, (c) => {
      if (c.kind !== 'implement') return undefined;
      const summary =
        c.attempt === 1
          ? `todos.invalid never resolves (RFC 2606). ${'x'.repeat(250)}`
          : 'curl still fails: the host is reserved';
      return { status: 'failed', pr: 0, branch: `feat/44-${c.attempt}`, summary, newIssues: [] };
    });
    const { reason } = result.blocked[0];
    assert.match(reason, /in 2 attempts: attempt 1: todos\.invalid never resolves/);
    assert.match(reason, /attempt 2: curl still fails: the host is reserved$/);
    const record = calls.find((c) => c.kind === 'block');
    assert.match(record?.prompt ?? '', /attempt 2: curl still fails: the host is reserved"/);
  });

  it('ends blocked when an earlier run blocked an issue, as the cut-off run would have (CP6)', async () => {
    const { result, calls } = await run({
      issues: [issue(43)],
      done: [42],
      blocked: [{ number: 44, title: 'Load starter todos' }],
    });
    assert.equal(result.status, 'blocked');
    assert.deepEqual(
      result.done.map((/** @type {any} */ d) => d.number),
      [43],
    );
    assert.deepEqual(result.blocked, [
      {
        number: 44,
        pr: 0,
        phase: 'earlier run',
        reason: 'Load starter todos: blocked before this run; the block comment on #44 says why',
        action: 'Do what the block comment on #44 says, then label it factory:ready again.',
        recorded: true,
      },
    ]);
    assert.equal(count(calls, { kind: 'block' }), 0, 'already recorded, so no block agent');
    assert.equal(
      calls.some((c) => c.n === 44),
      false,
      'never builds it',
    );
  });

  it('skips a dependent of an issue blocked before this run, saying so', async () => {
    const { result } = await run({
      issues: [issue(2, { dependsOn: [1] }), issue(3)],
      blocked: [1],
    });
    assert.equal(result.status, 'blocked');
    assert.deepEqual(result.skipped, [{ number: 2, reason: 'depends on #1, which is blocked' }]);
    assert.equal(result.blocked[0].number, 1);
  });

  it('still ends ok with nothing blocked before or during the run', async () => {
    const { result } = await run({ issues: [issue(1)], blocked: [] });
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.blocked, []);
  });

  it('blames the agent when every CI-and-merge attempt crashed', async () => {
    const { result } = await run({ issues: [issue(1)] }, (c) => {
      if (c.kind === 'merge') throw new Error('worktree failed');
      return undefined;
    });
    const [blocked] = result.blocked;
    assert.equal(blocked.phase, 'ci');
    assert.match(
      blocked.reason,
      /the CI-and-merge agent failed in all 3 attempts without a result \(worktree failed\)/,
    );
    assert.match(blocked.action, /^Nothing in PR #\d+ needs changing: /);
  });

  it('reports a block it could not record, for the skill to record', async () => {
    const { result } = await run({ issues: [issue(1)] }, (c) =>
      c.kind === 'implement'
        ? { status: 'failed', pr: 0, branch: '', summary: 'no', newIssues: [] }
        : c.kind === 'block'
          ? null
          : undefined,
    );
    assert.equal(result.blocked[0].recorded, false);
  });

  it('continues an issue whose PR an earlier run opened, from review', async () => {
    const { result, calls } = await run({ issues: [issue(5, { pr: 42, branch: 'feat/5-x' })] });
    assert.equal(result.status, 'ok');
    assert.equal(count(calls, { kind: 'implement' }), 0);
    assert.match(calls[0]?.prompt ?? '', /Review PR #42\./);
    assert.deepEqual(result.done, [{ number: 5, pr: 42, nits: 0 }]);
  });

  it('counts dependencies done in earlier runs as met', async () => {
    const { result } = await run({ issues: [issue(7, { dependsOn: [3] })], done: [3] });
    assert.equal(result.status, 'ok');
  });

  it('collects the new issues agents filed', async () => {
    const { result } = await run({ issues: [issue(1)] }, (c) =>
      c.kind === 'implement'
        ? {
            status: 'opened',
            pr: 101,
            branch: 'feat/1',
            summary: 'ok',
            newIssues: ['Add rate limiting'],
          }
        : undefined,
    );
    assert.deepEqual(result.newIssues, ['Add rate limiting']);
  });

  it('rejects a dependency cycle before calling any agent', async () => {
    const { result, calls } = await run({
      issues: [issue(1, { dependsOn: [2] }), issue(2, { dependsOn: [1] })],
    });
    assert.equal(result.status, 'failed');
    assert.match(result.error, /dependencies form a cycle: #1 → #2 → #1/);
    assert.equal(calls.length, 0);
  });
});

describe('build.js, limits', () => {
  it('runs at most maxParallel issues at once', async () => {
    const issues = [1, 2, 3, 4, 5].map((n) => issue(n));
    const { result, maxActive } = await run({ issues, maxParallel: 2 }, undefined, { delay: 5 });
    assert.equal(result.status, 'ok');
    assert.equal(maxActive, 2);
  });

  it('starts no issue it cannot afford and ends interrupted, within maxAgentCalls', async () => {
    const issues = [1, 2, 3].map((n) => issue(n));
    const { result, calls } = await run({ issues, maxAgentCalls: 9 });
    assert.equal(result.status, 'interrupted');
    assert.ok(calls.length <= 9, `${calls.length} calls`);
    assert.equal(result.done.length, 1);
    assert.deepEqual(
      result.unfinished.map((/** @type {any} */ u) => u.reason),
      ['the run reached maxAgentCalls', 'the run reached maxAgentCalls'],
    );
  });

  it('leaves an issue it cannot afford, and builds a cheaper one after it', async () => {
    const issues = [
      issue(1, { risk: 'high', areas: ['web'] }),
      issue(2, { risk: 'low' }),
      issue(3, { risk: 'low', dependsOn: [1] }),
    ];
    const { result, calls } = await run({ issues, maxAgentCalls: 5 });
    assert.deepEqual([result.done[0]?.number, result.status], [2, 'interrupted']);
    assert.equal(count(calls, { n: 3 }), 0, 'it waits for #1');
    assert.deepEqual(
      result.unfinished.map((/** @type {any} */ u) => u.number),
      [1, 3],
    );
  });

  it('stops an issue whose retries the budget cannot cover, leaving its PR for the next run', async () => {
    const { result, calls } = await run({ issues: [issue(1)], maxAgentCalls: 6 }, (c) =>
      c.kind === 'merge' ? { state: 'red', detail: 'flaky' } : undefined,
    );
    assert.ok(calls.length <= 6, `${calls.length} calls`);
    assert.equal(result.status, 'interrupted');
    assert.deepEqual(result.unfinished, [
      { number: 1, pr: 101, reason: 'the run reached maxAgentCalls while fixing CI' },
    ]);
  });

  it('builds an issue with the least build-plan.mjs asks for it, and starts none with less', async () => {
    for (const risk of ['low', 'medium', 'high']) {
      for (const areas of [
        ['web'],
        ['api'],
        ['mobile'],
        ['web', 'mobile'],
        ['extension', 'shared'],
      ]) {
        const one = issue(1, { risk, areas });
        const least = leastCalls({ risk, areas });
        const { result, calls } = await run({ issues: [one], maxAgentCalls: least });
        assert.equal(result.status, 'ok', `${risk} ${areas}`);
        // All but the block record.
        assert.equal(calls.length, least - 1);
        const less = await run({ issues: [one], maxAgentCalls: least - 1 });
        assert.deepEqual([less.calls.length, less.result.status], [0, 'interrupted']);
      }
    }
  });

  it('never exceeds the cap however the agents answer', async () => {
    for (const cap of [5, 7, 11, 16, 23]) {
      const { calls, result } = await run(
        {
          issues: [
            issue(1, { risk: 'high', areas: ['web'] }),
            issue(2),
            issue(3, { dependsOn: [1] }),
          ],
          maxAgentCalls: cap,
        },
        (c) =>
          c.kind === 'merge' && c.attempt < 3
            ? { state: 'red', detail: 'x' }
            : c.kind === 'review' && c.attempt === 1
              ? { blocking: [{ file: 'a', problem: 'p', fix: 'f' }], nits: [], summary: 's' }
              : undefined,
      );
      assert.ok(calls.length <= cap, `cap ${cap}: ${calls.length} calls`);
      assert.equal(result.agentCalls, calls.length);
    }
  });
});

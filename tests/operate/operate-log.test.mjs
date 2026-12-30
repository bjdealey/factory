// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESTIMATES } from '../../plugins/factory/scripts/budget.mjs';
import {
  FIX_RUN_CALLS,
  WEEKLY_AGENT_CALLS,
  checkRun,
  entry,
  parseEntry,
  readComments,
  state,
  weekOf,
} from '../../plugins/factory/scripts/operate-log.mjs';

const BIN = fileURLToPath(
  new URL('../../plugins/factory/scripts/operate-log.mjs', import.meta.url),
);
const WED = new Date('2026-12-16T07:00:00Z');

/**
 * An entry comment as an earlier run would have posted it.
 * @param {Partial<import('../../plugins/factory/scripts/operate-log.mjs').Entry>} extra
 * @param {string} [author]
 */
function logged(extra = {}, author = 'owner') {
  const record = {
    v: 1,
    kind: 'daily',
    at: '2026-12-15T07:00:00Z',
    cursor: '2026-12-15T07:00:00Z',
    week: '2026-12-14',
    calls: 2,
    weekCalls: 2,
    mode: 'full',
    triaged: [],
    prs: [],
    needsHuman: [],
    ...extra,
  };
  return { body: `<!-- factory:operate-log ${JSON.stringify(record)} -->\n**Daily run**`, author };
}

describe('weekOf: weeks start on Monday in London', () => {
  it('in winter (GMT), Sunday 23:30 UTC is still last week', () => {
    assert.equal(weekOf(new Date('2026-12-13T23:30:00Z')), '2026-12-07');
    assert.equal(weekOf(new Date('2026-12-14T00:00:00Z')), '2026-12-14');
    assert.equal(weekOf(WED), '2026-12-14');
  });

  it('in summer (BST), Sunday 23:30 UTC is already Monday', () => {
    assert.equal(weekOf(new Date('2026-06-14T22:30:00Z')), '2026-06-08');
    assert.equal(weekOf(new Date('2026-06-14T23:30:00Z')), '2026-06-15');
  });

  it('across a month and a year boundary', () => {
    assert.equal(weekOf(new Date('2027-01-01T12:00:00Z')), '2026-12-28');
  });
});

describe('state', () => {
  it('with no log yet: nothing spent, fixes allowed, no cursor', () => {
    const s = state([], { now: WED });
    assert.equal(s.weekCalls, 0);
    assert.equal(s.mode, 'full');
    assert.equal(s.cursor, null);
    assert.equal(s.limit, Math.floor(WEEKLY_AGENT_CALLS * 0.05));
    assert.equal(s.threshold, s.limit - FIX_RUN_CALLS);
  });

  it('reads the last entry, skipping comments that are not entries', () => {
    const s = state(
      [
        logged({ weekCalls: 2 }),
        { body: 'Thanks for the fix!', author: 'someone' },
        logged({ weekCalls: 9, calls: 7, cursor: '2026-12-15T19:00:00Z' }),
        { body: 'plain comment', author: 'owner' },
      ],
      { now: WED },
    );
    assert.equal(s.weekCalls, 9);
    assert.equal(s.cursor, '2026-12-15T19:00:00Z');
    assert.equal(s.entries, 2);
  });

  it('starts the count again on Monday', () => {
    const s = state([logged({ week: '2026-12-07', weekCalls: 30, calls: 4 })], { now: WED });
    assert.equal(s.weekCalls, 0);
    assert.equal(s.mode, 'full');
    assert.equal(s.cursor, '2026-12-15T07:00:00Z', 'the cursor carries over');
  });

  it('switches to triage-only above the threshold, not at it', () => {
    const { threshold } = state([], { now: WED });
    const at = state([logged({ weekCalls: threshold, calls: 2 })], { now: WED });
    const over = state([logged({ weekCalls: threshold + 1, calls: 2 })], { now: WED });
    assert.equal(at.mode, 'full');
    assert.equal(over.mode, 'triage-only');
  });

  it('ignores an entry forged by someone not trusted', () => {
    const comments = [
      logged({ weekCalls: 28, calls: 3 }, 'owner'),
      logged({ weekCalls: 0, calls: 0, cursor: '2030-01-01T00:00:00Z' }, 'stranger'),
    ];
    const s = state(comments, { now: WED, trust: ['Owner'] });
    assert.equal(s.weekCalls, 28);
    assert.equal(s.mode, 'triage-only');
    assert.equal(s.ignored, 1);
  });

  it('ignores a malformed entry', () => {
    const broken = { body: '<!-- factory:operate-log {"v":1,"kind":"daily","calls":-1} -->' };
    const s = state([logged({ weekCalls: 5, calls: 5 }), broken], { now: WED });
    assert.equal(s.weekCalls, 5);
    assert.equal(s.ignored, 1);
  });

  it('scales with --weekly once calibrated', () => {
    const s = state([], { now: WED, weekly: 1000 });
    assert.equal(s.limit, 50);
    assert.equal(s.threshold, 50 - FIX_RUN_CALLS);
  });
});

describe('entry', () => {
  it('adds the run to the week and summarises it', () => {
    const {
      entry: e,
      markdown,
      next,
    } = entry(
      {
        kind: 'issue',
        calls: 4,
        triaged: [
          { issue: 12, class: 'code-bug' },
          { issue: 13, class: 'noise' },
        ],
        prs: [41],
        needsHuman: [14],
        notes: ['The poller last ran 20 minutes ago.'],
      },
      [logged({ weekCalls: 6, calls: 6 })],
      { now: WED, trust: ['owner'] },
    );
    assert.equal(e.weekCalls, 10);
    assert.equal(e.week, '2026-12-14');
    assert.equal(e.cursor, '2026-12-16T07:00:00.000Z');
    assert.equal(next.weekCalls, 10);
    assert.deepEqual(parseEntry(markdown), e, 'the next run reads back what this one wrote');
    assert.match(
      markdown,
      /^\*\*Issue run\*\* · Wed 16 Dec 2026, 07:00 \(London\) · 4 agent calls · this week 10 of 31$/m,
    );
    assert.match(markdown, /^- Triaged: #12 \(code-bug\), #13 \(noise\)$/m);
    assert.match(markdown, /^- Draft hotfix PRs: #41$/m);
    assert.match(markdown, /^- Needs you: #14$/m);
    assert.match(markdown, /^- The poller last ran 20 minutes ago\.$/m);
    assert.match(markdown, /^- Next run: triage and fixes\.$/m);
  });

  it('a quiet run says so, and warns when the next run will be triage-only', () => {
    const { threshold } = state([], { now: WED });
    const { markdown } = entry(
      { kind: 'daily', calls: 1 },
      [logged({ weekCalls: threshold, calls: 3 })],
      {
        now: WED,
      },
    );
    assert.match(markdown, /^- Nothing new to triage\.$/m);
    assert.match(markdown, /^- Next run: triage only, since this week is over \d+ of 31 calls\.$/m);
  });

  it('records a triage-only run', () => {
    const { entry: e, markdown } = entry({ kind: 'daily', calls: 1, mode: 'triage-only' }, [], {
      now: WED,
    });
    assert.equal(e.mode, 'triage-only');
    assert.match(markdown, /^- Ran triage only: the week was over budget\.$/m);
  });

  it('keeps notes out of the hidden marker and escapes HTML in them', () => {
    const { markdown } = entry({ kind: 'daily', calls: 1, notes: ['look --> <b>here</b>'] }, [], {
      now: WED,
    });
    const first = markdown.split('\n')[0];
    assert.doesNotMatch(first, /look/);
    assert.match(markdown, /^- look --&gt; &lt;b&gt;here&lt;\/b&gt;$/m);
    assert.notEqual(parseEntry(markdown), null);
  });

  it('refuses a run it cannot record', () => {
    assert.throws(
      () => entry({ kind: 'weekly', calls: 1 }, [], { now: WED }),
      /kind must be one of/,
    );
    assert.throws(() => entry({ kind: 'daily', calls: 1.5 }, [], { now: WED }), /calls must be/);
    assert.deepEqual(
      checkRun({ kind: 'daily', calls: 0, triaged: [{ issue: 3, class: 'feature' }] }).length,
      1,
    );
    assert.equal(checkRun({ kind: 'daily', calls: 0, notes: ['two\nlines'] }).length, 1);
    assert.equal(checkRun({ kind: 'daily', calls: 0, cursor: 'yesterday' }).length, 1);
  });
});

describe('readComments', () => {
  it('reads gh, REST and plain-string shapes', () => {
    assert.deepEqual(readComments({ comments: [{ author: { login: 'a' }, body: 'x' }] }), [
      { body: 'x', author: 'a' },
    ]);
    assert.deepEqual(readComments([{ user: { login: 'b' }, body: 'y' }]), [
      { body: 'y', author: 'b' },
    ]);
    assert.deepEqual(readComments(['z']), [{ body: 'z' }]);
    assert.deepEqual(
      readComments([[{ user: { login: 'a' }, body: '1' }], [{ user: { login: 'b' }, body: '2' }]]),
      [
        { body: '1', author: 'a' },
        { body: '2', author: 'b' },
      ],
      'pages from gh api --paginate --slurp',
    );
    assert.throws(() => readComments({ nope: true }), /comments must be a JSON list/);
  });
});

describe('the budget it enforces', () => {
  it('uses the same weekly allowance as budget.mjs', () => {
    assert.equal(WEEKLY_AGENT_CALLS, ESTIMATES.weeklyAgentCalls);
  });
});

describe('operate-log.mjs', () => {
  /** @param {string[]} args @param {string} [input] */
  const run = (args, input) =>
    spawnSync(process.execPath, [BIN, ...args], {
      encoding: 'utf8',
      input,
      env: { ...process.env, FACTORY_NOW: '' },
    });

  it('state and entry from files and stdin', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-operate-log-'));
    try {
      const comments = join(dir, 'comments.json');
      writeFileSync(
        comments,
        JSON.stringify({
          comments: [{ ...logged({ weekCalls: 3, calls: 3 }), author: { login: 'owner' } }],
        }),
      );
      const s = run([
        'state',
        '--comments',
        comments,
        '--trust',
        'owner',
        '--now',
        WED.toISOString(),
      ]);
      assert.equal(s.status, 0, s.stderr);
      assert.equal(JSON.parse(s.stdout).weekCalls, 3);

      const e = run(
        [
          'entry',
          '--run',
          '-',
          '--comments',
          comments,
          '--trust',
          'owner',
          '--now',
          WED.toISOString(),
        ],
        JSON.stringify({ kind: 'daily', calls: 2 }),
      );
      assert.equal(e.status, 0, e.stderr);
      assert.equal(parseEntry(e.stdout)?.weekCalls, 5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bad usage and invalid input exit 2', () => {
    assert.equal(run([]).status, 2);
    assert.equal(run(['entry']).status, 2);
    const bad = run(['entry', '--run', '-'], JSON.stringify({ kind: 'daily', calls: -1 }));
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /invalid run/);
    assert.equal(run(['state', '--now', 'soon']).status, 2);
    assert.equal(run(['state', '--comments', '-'], 'not json').status, 2);
  });
});

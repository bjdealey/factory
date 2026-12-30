// @ts-check
// An issue's marker names the cycle that planned it (spec R6.5, ADR 6), so a feature's plan never
// picks up an earlier cycle's issue by its key.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  parseTaskIssue,
  renderTaskIssue,
  taskCycle,
  taskKey,
} from '../../plugins/factory/scripts/lib/task-issue.mjs';

const CLI = fileURLToPath(
  new URL('../../plugins/factory/scripts/create-issues.mjs', import.meta.url),
);
const STUB = fileURLToPath(new URL('gh-stub.mjs', import.meta.url));

/** @param {string} key @param {string[]} [dependsOn] */
const issue = (key, dependsOn = []) => ({
  ...{ key, title: `Build ${key}`, goal: `${key} works.`, acceptance: ['it works'] },
  ...{ verify: 'pnpm test', likelyFiles: [`apps/web/src/${key}.ts`], spec: 'spec/SPEC.md#a' },
  ...{ dependsOn, risk: /** @type {const} */ ('low'), riskReason: 'small' },
  areas: [/** @type {const} */ ('web')],
});

describe("a task issue's cycle", () => {
  it('is in the marker, and changes nothing else that is read from the issue', () => {
    const before = renderTaskIssue(issue('api'), new Map());
    const after = renderTaskIssue(issue('api'), new Map(), 'team-export');
    assert.match(after, /^<!-- factory:task v1 key=api cycle=team-export -->\n/);
    assert.deepEqual([taskKey(after), taskCycle(after)], ['api', 'team-export']);
    assert.deepEqual([taskKey(before), taskCycle(before)], ['api', 'v1']);
    assert.deepEqual(parseTaskIssue(after), parseTaskIssue(before));
    assert.equal(taskCycle('### Goal\n\nWritten by hand.'), 'v1');
  });
});

describe('create-issues.mjs --cycle', () => {
  /** @type {string} */
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'factory-cycle-issues-'));
    const plan = { issues: [issue('model'), issue('api', ['model'])] };
    writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** @param {string[]} args */
  const run = (...args) => {
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, FACTORY_GH_BIN: STUB, GH_STUB_DIR: dir, FACTORY_DIR: dir };
    delete env.GH_STUB_FAIL_CREATE_AT;
    const result = spawnSync(process.execPath, [CLI, '--plan', join(dir, 'plan.json'), ...args], {
      ...{ cwd: dir, encoding: 'utf8', env },
    });
    const made = () =>
      JSON.parse(result.stdout).issues.map((/** @type {any} */ i) => [i.number, i.created]);
    return { status: result.status, stderr: result.stderr, made };
  };
  const bodies = () =>
    JSON.parse(readFileSync(join(dir, 'issues.json'), 'utf8')).map(
      (/** @type {any} */ i) => i.body,
    );

  it('makes new issues for a key an earlier cycle used, and none on a second run', () => {
    const first = [
      [101, true],
      [102, true],
    ];
    assert.deepEqual(run().made(), first);
    const second = run('--cycle', 'team-export');
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(second.made(), [
      [103, true],
      [104, true],
    ]);
    // Its dependency is the issue of its own cycle.
    assert.deepEqual(parseTaskIssue(bodies()[3]).dependsOn, [103]);
    assert.deepEqual(run('--cycle', 'team-export').made(), [
      [103, false],
      [104, false],
    ]);
    // The first cycle's issues have no cycle in them, and are v1's.
    assert.deepEqual(run('--cycle', 'v1').made(), [
      [101, false],
      [102, false],
    ]);
    assert.equal(bodies().length, 4);
  });

  it('refuses a slug that could not name a folder, before it creates anything', () => {
    for (const slug of ['Team Export', '../x', 'a'.repeat(51), '']) {
      const { status, stderr } = run('--cycle', slug);
      assert.equal(status, 2, slug);
      assert.match(stderr, /--cycle must be lowercase words/);
    }
  });
});

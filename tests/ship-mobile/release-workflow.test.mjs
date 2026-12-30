// @ts-check
// Cycle 3, R3: the shape of the mobile template's release.yml. release-mobile.test.mjs runs its steps;
// actionlint (plugin-ci's `templates` job) checks the syntax.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';
import { job, scripts, workflow } from './release-harness.mjs';

const release = job('release-mobile');

describe("the mobile product's release.yml", () => {
  it('runs on a push to main, except a planning-only one, and in no other way', () => {
    assert.match(workflow, /\non:\n {2}push:\n {4}branches: \[main\]\n/);
    assert.doesNotMatch(workflow, /workflow_dispatch|schedule|pull_request|workflow_run/);
    const ignored = /paths-ignore: \[([^\]]*)\]/.exec(workflow)?.[1] ?? '';
    for (const path of [
      'spec/**',
      'docs/**',
      'tasks/**',
      'CONSTRAINTS.md',
      '.factory/product.json',
    ])
      assert.ok(ignored.includes(`'${path}'`), path);
    assert.match(workflow, /concurrency:\n {2}group: release\n {2}cancel-in-progress: false\n/);
  });

  it('releases in production, and only a version that has no tag yet', () => {
    assert.match(release, /\n {4}environment:\n {6}name: production\n/);
    assert.match(release, /needs: \[plan, read-app\]\n/);
    assert.match(
      job('read-app'),
      /needs: plan\n[^]*?if: needs\.plan\.outputs\.deploy == 'true' && needs\.plan\.outputs\.tagged != 'true'\n/,
    );
    assert.match(job('plan'), /run: node scripts\/release-plan\.mjs/);
    // It builds the merge commit, not what a script in the repo says.
    assert.doesNotMatch(workflow, / ref: /);
  });

  it('holds one key, in the one step that needs it', () => {
    for (const name of ['plan', 'read-app', 'publish', 'report'])
      assert.doesNotMatch(job(name), /secrets\.|environment:/, name);
    // Beside it, nothing of the product's is installed or run.
    assert.doesNotMatch(release, /pnpm\/|pnpm install|node scripts|npm (run|ci)|contents: write/);
    const uses = [...workflow.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]);
    assert.deepEqual(uses, ['EXPO_TOKEN', 'EXPO_TOKEN']);
    const withToken = scripts().filter((s) => 'EXPO_TOKEN' in s.env);
    assert.deepEqual(
      withToken.map((s) => s.name),
      ['Build it and send it to testers'],
    );
    // Before that, only whether it's there.
    assert.match(release, /HAS_TOKEN: \$\{\{ secrets\.EXPO_TOKEN != '' \}\}/);
    assert.match(workflow, /\npermissions: \{\}\n/);
  });

  it('puts no expression into a script, and pins what it runs', () => {
    for (const name of ['read-app', 'release-mobile', 'publish', 'report'])
      for (const step of scripts(name)) assert.ok(!step.script.includes('${{'), step.name);
    for (const [, uses] of workflow.matchAll(/uses: (\S+)/g)) assert.match(uses, /@v\d+$/);
    assert.match(
      workflow,
      /--ignore-scripts [^\n]*--before=\d{4}-\d\d-\d\d eas-cli@\d+\.\d+\.\d+\n/,
    );
    assert.match(workflow, /pnpm install --frozen-lockfile\n/);
    assert.doesNotMatch(workflow, /@latest|npx|cache:/);
  });

  it('has no way to the public', () => {
    assert.match(workflow, /track: 'internal'/);
    assert.equal([...workflow.matchAll(/\btrack: '/g)].length, 1);
    assert.doesNotMatch(workflow, /metadata|--groups|rollout|submitForReview|submit-for-review/);
    const example = JSON.parse(
      readFileSync(join(TEMPLATES_DIR, 'mobile', 'apps', 'mobile', 'eas.json'), 'utf8'),
    );
    assert.deepEqual(example.submit, {
      testers: { android: { track: 'internal', releaseStatus: 'completed' } },
    });
  });

  it('ends its own wait before GitHub ends the job, after 5.5 hours', () => {
    const wait = Number(/WAIT_MINUTES: '(\d+)'/.exec(release)?.[1]);
    const limit = Number(/timeout-minutes: (\d+)/.exec(release)?.[1]);
    assert.equal(wait, 330);
    assert.ok(limit > wait + 15 && limit < 360);
  });
});

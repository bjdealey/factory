// @ts-check
// Cycle 4, R4: the shape of the extension template's release.yml. release-extension.test.mjs runs its steps;
// actionlint (plugin-ci's `templates` job) checks the syntax.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { job, steps, workflow } from './release-harness.mjs';

const release = job('release-extension');

describe("the extension's release.yml", () => {
  it('runs on a push to main, except a planning-only one or one of settings alone', () => {
    assert.match(workflow, /\non:\n {2}push:\n {4}branches: \[main\]\n/);
    assert.doesNotMatch(workflow, /schedule|pull_request|workflow_run/);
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

  it('releases in production, and needs no secret', () => {
    assert.match(release, /\n {4}environment:\n {6}name: production\n/);
    assert.match(release, /needs: plan\n {4}if: needs\.plan\.outputs\.deploy == 'true'\n/);
    assert.doesNotMatch(workflow, /secrets\./);
    assert.match(workflow, /\npermissions: \{\}\n/);
    assert.equal([...workflow.matchAll(/contents: write/g)].length, 1);
    assert.doesNotMatch(workflow.replace(/github\.ref\b/g, ''), /\n +ref: \$/);
  });

  it("keeps GitHub's token from the steps that run the product's code", () => {
    const withToken = steps('release-extension').filter((step) => 'GH_TOKEN' in step.env);
    assert.deepEqual(
      withToken.map((step) => step.id),
      ['look', 'notes', 'upload', 'compare', 'publish'],
    );
    for (const step of withToken)
      assert.ok(step.node && !/pnpm|scripts\//.test(step.script), step.id);
    const checkouts = [...workflow.matchAll(/actions\/checkout@/g)].length;
    assert.equal([...workflow.matchAll(/persist-credentials: false/g)].length, checkouts);
  });

  it('puts no expression into a script, names every step, and pins what it uses', () => {
    for (const name of ['plan', 'release-extension'])
      for (const step of steps(name)) {
        assert.ok(!step.script.includes('${{'), step.name);
        assert.ok(step.id && step.name, step.script);
      }
    for (const [, uses] of workflow.matchAll(/uses: (\S+)/g)) assert.match(uses, /@v\d+$/);
    assert.match(workflow, /pnpm install --frozen-lockfile\n/);
    assert.doesNotMatch(workflow, /@latest|npx|cache:/);
  });
});

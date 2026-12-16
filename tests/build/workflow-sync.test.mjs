// @ts-check
// workflows/build.js carries copies of the wave planner and the review schema (a workflow script
// can't import them). This fails when a copy is stale: run `npm run workflows`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { BUILD_JS, generateBuild } from '../../scripts/gen-workflows.mjs';

describe('workflow scripts', () => {
  it('build.js carries the current wave planner and review schema', async () => {
    const current = readFileSync(BUILD_JS, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(
      await generateBuild(current),
      current,
      'build.js is out of date: run `npm run workflows`',
    );
  });
});

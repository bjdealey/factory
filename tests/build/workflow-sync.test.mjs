// @ts-check
// Workflow scripts carry copies of shared code (they can't import it): build.js the wave planner
// and review schema, verify.js the findings schema. This fails when a copy is stale: run
// `npm run workflows`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { WORKFLOWS, generate } from '../../scripts/gen-workflows.mjs';

describe('workflow scripts', () => {
  for (const file of WORKFLOWS) {
    it(`${file.split(/[\\/]/).pop()} carries the current shared code`, async () => {
      const current = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      assert.equal(await generate(file, current), current, 'out of date: run `npm run workflows`');
    });
  }
});

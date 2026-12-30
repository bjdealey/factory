// @ts-check
// T37: the wave planner.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dependentsOf, planWaves } from '../../plugins/factory/scripts/lib/waves.mjs';

/** @param {number} number @param {number[]} [dependsOn] */
const issue = (number, dependsOn = []) => ({ number, dependsOn });

describe('planWaves', () => {
  it('groups issues so every dependency is in an earlier wave', () => {
    const result = planWaves([issue(4, [2]), issue(1), issue(2, [1]), issue(3, [1]), issue(5)]);
    assert.deepEqual(result, { waves: [[1, 5], [2, 3], [4]], skipped: [], cycle: null });
  });

  it('counts dependencies that are already done as met', () => {
    const result = planWaves([issue(7, [3]), issue(8, [7])], { done: [3] });
    assert.deepEqual(result.waves, [[7], [8]]);
  });

  it('skips everything downstream of a blocked issue, with the reason', () => {
    const result = planWaves([issue(1), issue(2, [1]), issue(3, [2]), issue(4)], { blocked: [1] });
    assert.deepEqual(result.waves, [[4]]);
    assert.deepEqual(result.skipped, [
      { number: 2, reason: 'depends on #1, which is blocked' },
      { number: 3, reason: 'depends on #2, which is skipped' },
    ]);
  });

  it('skips an issue whose dependency is neither done nor listed, naming a blocked one', () => {
    const result = planWaves([issue(2, [99]), issue(3), issue(4, [98])], { blocked: [98] });
    assert.deepEqual(result.waves, [[3]]);
    assert.deepEqual(result.skipped, [
      { number: 2, reason: "depends on #99, which isn't done or ready to build" },
      { number: 4, reason: 'depends on #98, which is blocked' },
    ]);
  });

  it('rejects a cycle and names it', () => {
    const result = planWaves([issue(1, [3]), issue(2, [1]), issue(3, [2]), issue(4)]);
    assert.deepEqual(result.cycle, [1, 3, 2, 1]);
    assert.deepEqual(result.waves, []);
  });
});

describe('dependentsOf', () => {
  it('finds direct and indirect dependents, in list order', () => {
    const issues = [issue(1), issue(2, [1]), issue(3, [2]), issue(4), issue(5, [3, 4])];
    assert.deepEqual(dependentsOf(issues, 1), [2, 3, 5]);
    assert.deepEqual(dependentsOf(issues, 4), [5]);
    assert.deepEqual(dependentsOf(issues, 5), []);
  });
});

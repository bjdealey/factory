// @ts-check
// T11/T12: the plugin eval suite has a status and a resume case for every ledger fixture, and
// each case seeds exactly that fixture.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

const EVALS = fileURLToPath(new URL('../../plugins/factory/evals/', import.meta.url));
const LEDGERS = fileURLToPath(new URL('../fixtures/ledgers/', import.meta.url));
const STATES = readdirSync(LEDGERS)
  .filter((name) => name.endsWith('.json'))
  .map((name) => name.slice(0, -'.json'.length));

describe('eval suite', () => {
  test('covers all six ledger fixtures', () => {
    assert.deepEqual(STATES.sort(), [
      'blocked',
      'fresh',
      'gate1-pending',
      'gate2-pending',
      'mid-build',
      'released',
    ]);
  });

  for (const kind of ['status', 'resume']) {
    for (const state of STATES) {
      test(`${kind}-${state}: seeds the fixture and runs /factory:${kind}`, () => {
        const dir = join(EVALS, `${kind}-${state}`);
        assert.equal(
          readFileSync(join(dir, 'ledger.json'), 'utf8'),
          readFileSync(join(LEDGERS, `${state}.json`), 'utf8'),
          'ledger.json is a byte-for-byte copy of the fixture',
        );
        assert.match(readFileSync(join(dir, 'case.yaml'), 'utf8'), /scaffold_script: scaffold\.sh/);
        assert.match(
          readFileSync(join(dir, 'scaffold.sh'), 'utf8'),
          /\/ledger\.json" \.factory\/ledger\.json/,
        );
        assert.match(
          readFileSync(join(dir, 'prompt.md'), 'utf8'),
          new RegExp(`\\n/factory:${kind}\\n$`),
        );
        // resume-fresh hands off to /factory:start, the interactive stage, which may ask.
        const graders =
          kind === 'resume' && state === 'fresh'
            ? ['next-step.md']
            : ['next-step.md', 'no-question.md'];
        for (const grader of graders) {
          assert.ok(existsSync(join(dir, 'graders', grader)), grader);
        }
      });
    }
  }
});

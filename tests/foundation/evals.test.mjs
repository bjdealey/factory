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
  test('a feature starts on a released product, and is refused during a build', () => {
    const asked = /\/factory:start "Add due dates to tasks"/;
    for (const [name, graders] of Object.entries({
      'feature-start': ['loads-start', 'starts-cycle', 'draft-first', 'no-setup'],
      'feature-refused': ['loads-start', 'says-build', 'nothing-more', 'no-question'],
    })) {
      const dir = join(EVALS, name);
      assert.match(readFileSync(join(dir, 'case.yaml'), 'utf8'), new RegExp(`name: ${name}\\n`));
      const prompt = readFileSync(join(dir, 'prompt.md'), 'utf8');
      assert.match(prompt, asked);
      assert.match(prompt, /ledger\.mjs new-cycle/);
      for (const grader of graders)
        assert.ok(existsSync(join(dir, 'graders', `${grader}.md`)), grader);
    }
  });

  test('a repo to convert is asked about, and one with an open PR only gets its link', () => {
    for (const [name, graders] of Object.entries({
      'convert-offer': ['loads-start', 'asks-to-convert', 'one-question', 'no-new-repo'],
      'convert-open': ['loads-start', 'gives-link', 'says-continue', 'no-question', 'nothing-more'],
    })) {
      const dir = join(EVALS, name);
      assert.match(readFileSync(join(dir, 'case.yaml'), 'utf8'), new RegExp(`name: ${name}\\n`));
      assert.match(readFileSync(join(dir, 'prompt.md'), 'utf8'), /`status\.mjs --json` prints/);
      for (const grader of graders)
        assert.ok(existsSync(join(dir, 'graders', `${grader}.md`)), grader);
    }
  });

  test('an extension is asked for its sites alone, and refused in a repo with code', () => {
    for (const [name, graders] of Object.entries({
      'extension-sites': ['loads-start', 'asks-sites', 'one-question', 'no-permissions'],
      'extension-refused': ['loads-start', 'says-why', 'new-repo', 'nothing-run', 'no-question'],
    })) {
      const dir = join(EVALS, name);
      assert.match(readFileSync(join(dir, 'case.yaml'), 'utf8'), new RegExp(`name: ${name}\\n`));
      const prompt = readFileSync(join(dir, 'prompt.md'), 'utf8');
      assert.match(prompt, /\/factory:start "A browser extension/);
      assert.match(prompt, /allowed_tools: \[Skill, Read\]/);
      for (const grader of graders)
        assert.ok(existsSync(join(dir, 'graders', `${grader}.md`)), grader);
      assert.ok(readFileSync(join(EVALS, 'README.md'), 'utf8').includes(`\`${name}\``), name);
    }
  });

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

  test('every pattern a grader has is a regular expression', () => {
    let checked = 0;
    for (const file of readdirSync(EVALS, { recursive: true, encoding: 'utf8' })) {
      if (!/[\\/]graders[\\/][^\\/]+\.md$/.test(file)) continue;
      const text = readFileSync(join(EVALS, file), 'utf8');
      const pattern = /^(?:pattern|input_match): '(.*)'$/m.exec(text)?.[1];
      if (pattern === undefined) continue;
      assert.doesNotThrow(() => new RegExp(pattern.replaceAll("''", "'")), file);
      checked += 1;
    }
    assert.ok(checked > 40, `${checked} patterns read`);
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

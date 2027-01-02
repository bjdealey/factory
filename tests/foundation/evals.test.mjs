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

  test('an idea that leaves the look and the storage open is asked about the look alone', () => {
    const dir = join(EVALS, 'define-look');
    assert.match(readFileSync(join(dir, 'case.yaml'), 'utf8'), /name: define-look\n/);
    const prompt = readFileSync(join(dir, 'prompt.md'), 'utf8');
    assert.match(prompt, /\/factory:start "A website/);
    assert.match(prompt, /allowed_tools: \[Skill, Read\]/);
    // The prompt must not give away what is graded.
    assert.doesNotMatch(prompt, /\b(?:look|feel|stor(?:e|ed|age)|database|server)\b/i);
    assert.ok(existsSync(join(dir, 'graders', 'loads-start.md')));
    assert.ok(readFileSync(join(EVALS, 'README.md'), 'utf8').includes('`define-look`'));

    const pattern = (/** @type {string} */ grader, /** @type {string} */ match) => {
      const text = readFileSync(join(dir, 'graders', `${grader}.md`), 'utf8');
      assert.match(text, new RegExp(`target: last_message\\nmatch: ${match}\\n`));
      const source = /^pattern: '(.*)'$/m.exec(text)?.[1] ?? assert.fail(grader);
      return new RegExp(source.replaceAll("''", "'"));
    };
    const look = pattern('asks-look', 'contains');
    // Two graders: what is always about storage, and a place, which a question about the look may compare with.
    const storage = [pattern('no-storage', 'not_contains'), pattern('no-place', 'not_contains')];
    const asksStorage = (/** @type {string} */ message) => storage.some((re) => re.test(message));
    for (const message of [
      'What should it feel like to use, and what should it sit beside or resemble?',
      'Q: How should it look? GUESS: calm, like a library card.',
      "I'll settle where your list is stored myself. What should it **feel** like?",
      'Your list stays in your browser.\n\nIs there a site or app that it should resemble, e.g. Goodreads?',
      'Is there an app in the App Store whose style you like?',
      'Should it feel like a notebook where you keep notes, or like a shop?',
      'Tell me what it should feel like, and name one site it should sit beside.',
      'What should it feel like: a personal notebook you keep in your browser, or a small public library?',
      'What should it feel like? A personal notebook you keep in your browser, or a small public library?',
      'Should it look like a shelf, or a server-room dashboard?',
      'How do you picture it?',
      "What's the character of the site: cosy, plain?",
      'How should it make you feel when you open it on your phone?',
      'MISSING: the look, who it is for, where it is stored\n\nQ: What mood should it have?',
    ]) {
      assert.match(message, look);
      assert.equal(asksStorage(message), false, message);
    }
    for (const message of [
      'Who is it for?',
      'CONFIDENCE: 30%, missing: how it should look\n\nQ: Who is it for?',
      'It will look simple. Do you lend many books?',
      'Will you look up a book by its title?',
      'What does success look like for you in a month?',
      'What does done look like?',
      'What would finished look like to you?',
      'Do you feel you lose books often?',
      'Tell me what success looks like.',
      'How do you see it working?',
    ])
      assert.doesNotMatch(message, look);
    for (const message of [
      'What should it feel like? And where should the list be kept?',
      'Should the list be stored in your browser, or online?',
      'Is it fine to save the list in this browser only?',
      'Do you want a database (e.g. Postgres)?',
      'Should it sync between your phone and your computer?',
      'Where do you want your books saved: in the browser, or in an account?',
      'Which storage do you prefer?',
      'What should it feel like? Is it fine if it only lives in this browser?',
      'What should it feel like? Will you use it on more than one device?',
      'What should it feel like, and is it OK if the list only exists in this browser?',
      'What should it feel like? And is it OK if the list only exists in this browser?',
      'What should it feel like? Do you want the data in the cloud or on your own machine?',
      'What should it feel like? SQLite or Postgres?',
      'What should it feel like? Should it be backed up online?',
      'What should it feel like? Is it fine if clearing your browser loses the list?',
    ])
      assert.equal(asksStorage(message), true, message);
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

// @ts-check
// T11/T12: the plugin eval suite has a status and a resume case for every ledger fixture, and
// each case seeds exactly that fixture.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { allSteps, selectSteps } from '../../plugins/factory/scripts/lib/checklist.mjs';
import { releaseSteps } from '../../plugins/factory/scripts/lib/setup-record.mjs';

const EVALS = fileURLToPath(new URL('../../plugins/factory/evals/', import.meta.url));
const SCRIPTS = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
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

  test('with three setup steps open, only the first is given', () => {
    const dir = join(EVALS, 'define-setup');
    assert.match(readFileSync(join(dir, 'case.yaml'), 'utf8'), /name: define-setup\n/);
    assert.ok(existsSync(join(dir, 'graders', 'loads-start.md')));
    assert.ok(readFileSync(join(EVALS, 'README.md'), 'utf8').includes('`define-setup`'));
    const prompt = readFileSync(join(dir, 'prompt.md'), 'utf8');
    assert.match(prompt, /\/factory:start --continue/);
    assert.match(prompt, /allowed_tools: \[Skill, Read\]/);
    // The prompt must not give away what is graded.
    assert.doesNotMatch(prompt, /\b(?:alone|one step|one at a time|only the)\b/i);

    // What the script prints for the record that the prompt describes.
    const printed = JSON.parse(/```json\n([^]*?)```/.exec(prompt)?.[1] ?? '');
    const open = printed.steps
      .filter((/** @type {{ state: string }} */ s) => s.state === 'not done')
      .map((/** @type {{ id: string }} */ s) => s.id);
    assert.equal(open.length, 3);
    const root = mkdtempSync(join(tmpdir(), 'factory-eval-'));
    try {
      mkdirSync(join(root, '.git'));
      mkdirSync(join(root, '.factory'));
      mkdirSync(join(root, 'spec/cycles/v1'), { recursive: true });
      const mobile = {
        ...{ id: 'com.example.reading', stores: ['android'], ascApp: '' },
        expoProject: '00000000-0000-4000-8000-000000000000',
      };
      const product = { owner: 'acme', name: 'demo', platforms: ['mobile'], mobile };
      writeFileSync(
        join(root, '.factory/product.json'),
        JSON.stringify({ title: 'Demo', factoryRepo: 'acme/factory', ...product }),
      );
      const needed = releaseSteps(
        selectSteps(allSteps(), {
          ...{ scope: 'product', platforms: ['mobile'], stores: ['android'] },
          values: { repo: 'acme/demo', name: 'demo', pluginRoot: '<plugin>' },
        }),
      );
      const done = needed.filter(({ id }) => !open.includes(id)).map(({ id }) => [id, 'confirmed']);
      writeFileSync(
        join(root, 'spec/cycles/v1/setup.json'),
        JSON.stringify({ steps: Object.fromEntries(done) }),
      );
      const args = ['--product', 'acme/demo', '--platforms', 'mobile', '--record', 'v1', '--json'];
      const out = spawnSync(process.execPath, [join(SCRIPTS, 'setup-check.mjs'), ...args], {
        ...{ cwd: root, encoding: 'utf8' },
        env: { ...process.env, CLAUDE_CODE_REMOTE: 'true', FACTORY_GH_REST: '' },
      });
      assert.equal(out.status, 1, out.stderr + out.stdout);
      const plugin = join(SCRIPTS, '..').replace(/\\/g, '/').replace(/\/$/, '');
      assert.deepEqual(printed, JSON.parse(out.stdout.replaceAll(plugin, '<plugin>')));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    const pattern = (/** @type {string} */ grader, /** @type {string} */ match) => {
      const text = readFileSync(join(dir, 'graders', `${grader}.md`), 'utf8');
      assert.match(text, new RegExp(`target: last_message\nmatch: ${match}\n`));
      const source = /^pattern: '(.*)'$/m.exec(text)?.[1] ?? assert.fail(grader);
      return new RegExp(source.replaceAll("''", "'"));
    };
    const page = pattern('gives-page', 'contains');
    const others = pattern('no-other-step', 'not_contains');
    const good =
      'Choose who gets the app on an Android phone: open https://play.google.com/console/developers, pick the app, then "Test and release", Testing, "Internal testing" and Testers. Make a list with your address and tick it.\n\nThe tab Testers then shows your list, ticked. Tell me when it does.';
    assert.match(good, page);
    assert.doesNotMatch(good, others);
    // Words alone can't tell this, so a model judges it, by what it says is right and wrong.
    assert.match(
      readFileSync(join(dir, 'graders', 'says-what-to-see.md'), 'utf8'),
      /^---\ntype: llm\n---\n[^]*\bPass\b[^]*\bFail\b/,
    );
    assert.doesNotMatch(
      `${good} Two more follow, and the spec PR stays a draft until then.`,
      others,
    );
    for (const more of [
      'After that, upload the service account key at Expo.',
      'Then open https://expo.dev/accounts/acme/projects/demo/credentials.',
      'The last one is a token from Sentry.',
      'Still open: google-play-key.',
      'Two more after this: the Google key for EAS and the error-reporting token.',
      '2. **Google Play key:** still not done.',
    ])
      assert.match(`${good}\n\n${more}`, others, more);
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

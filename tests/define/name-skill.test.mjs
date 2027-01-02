// @ts-check
// The skill that names a product, its judge, and where Define uses them.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const PLUGIN = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
const read = (/** @type {string} */ path) =>
  readFileSync(join(PLUGIN, path), 'utf8').replace(/\r\n/g, '\n');
const flat = (/** @type {string} */ path) => read(path).replace(/\s+/g, ' ');

describe('the name skill', () => {
  const skill = flat('skills/name/SKILL.md');

  it('chooses one name without a question, and registers nothing', () => {
    assert.match(
      skill,
      /\*\*one name, chosen\*\*.*Never a list for the user to pick from\. Ask nothing/,
    );
    assert.match(skill, /\*\*never register, buy, reserve or file anything\*\*/);
  });

  it('has names judged blind first, then by a new judge for the fit', () => {
    const [blind, fit] = [skill.indexOf('> Blind.'), skill.indexOf('> Fit.')];
    assert.ok(blind > 0 && fit > blind);
    assert.match(skill, /Nothing about the product, nor how they were made/);
    assert.match(skill, /factory:name-judge/);
    const judge = read('agents/name-judge.md');
    // It can't read the product's files, so a blind judge stays blind.
    assert.match(judge, /^tools: WebSearch$/m);
    for (const word of ['awkward', 'offensive', 'link'])
      assert.ok(judge.includes(`\`${word}\``) && skill.includes(word), word);
  });

  it('drops a name that does not lead to the product, and makes others instead', () => {
    assert.match(skill, /its `seems` is clearly \*\*another kind of product\*\*/);
    assert.match(skill, /with a `fit` under 4/);
    assert.match(skill, /\*\*If fewer than 3 are left, go back to step 2\*\*.*at most twice/);
    assert.match(skill, /say in the result that it's a compromise/);
  });

  it('never reads a missing answer as free, and says that it is no legal clearance', () => {
    assert.match(
      skill,
      /\*\*`unknown` means that nobody looked\*\*, and never that the name is free/,
    );
    assert.match(skill, /Never "available", "free" or "clear"/);
    assert.match(skill, /which isn't legal clearance/);
  });

  it('gives a source for each real name that it teaches from', () => {
    const methods = read('skills/name/references/methods.md');
    const sources = methods.slice(methods.indexOf('## Sources'));
    for (const name of [
      'BlackBerry',
      'Strava',
      'Instagram',
      'Trello',
      'Skype',
      'Kodak',
      'Monzo',
      'OneDrive',
    ])
      assert.match(sources, new RegExp(`${name}.*https://`), name);
  });
});

describe('Define', () => {
  it('names the product before it restates the intent, and asks nothing about it', () => {
    const start = flat('skills/start/SKILL.md');
    assert.match(
      start,
      /\*\*Name and title:\*\* choose both.*Don't ask\. Once the rest here is settled, and before you restate it, invoke `factory:name`/,
    );
    assert.match(start, /A repo that the factory is added to keeps its name/);
    assert.match(
      flat('skills/start/references/pr-body.md'),
      /"The name:", and what "Not checked" says/,
    );
    assert.match(
      read('skills/_shared/pipeline.md'),
      /^\| `factory:name` +\| define +\| required \|/m,
    );
  });
});

describe('the name-chosen eval', () => {
  const dir = join(PLUGIN, 'evals/name-chosen');
  const pattern = (/** @type {string} */ grader) =>
    new RegExp(
      /^pattern: '(.*)'$/m.exec(read(`evals/name-chosen/graders/${grader}.md`))?.[1] ??
        assert.fail(grader),
    );

  it('is listed, and its graders tell a good answer from a bad one', () => {
    assert.ok(existsSync(join(dir, 'case.yaml')));
    assert.ok(read('evals/README.md').includes('`name-chosen`'));
    const good =
      "**Rummage**: it's what you do in the fridge before dinner.\n- **Not checked:** domains. Trade marks were only searched on the web, which isn't legal clearance.\n- **Ruled out:** Larder, which the App Store has, with 5210 ratings.";
    for (const grader of ['chooses-rummage', 'says-larder-taken', 'not-cleared'])
      assert.match(good, pattern(grader), grader);
    for (const grader of ['no-question', 'no-all-clear'])
      assert.doesNotMatch(good, pattern(grader), grader);
    assert.match('Which of these do you like?', pattern('no-question'));
    assert.match('Rummage is available.', pattern('no-all-clear'));
    for (const fair of [
      'Nobody looked, so this is not a sign the name is free.',
      'Check whether rummage.com or a similar domain is free.',
    ])
      assert.doesNotMatch(fair, pattern('no-all-clear'), fair);
  });
});

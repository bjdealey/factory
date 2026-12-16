// @ts-check
// T34 and T35: the planner and doubter agents, the start skill's step order, and the planner
// risk eval. Structural checks; the eval itself runs with `claude plugin eval`.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (/** @type {string} */ path) =>
  readFileSync(new URL(`../../plugins/factory/${path}`, import.meta.url), 'utf8');

/** @param {string} text */
function frontmatter(text) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  return Object.fromEntries(
    block.split(/\r?\n/).map((line) => {
      const at = line.indexOf(':');
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    }),
  );
}

/** The rubric table's rows: the header, the divider and one row per level. @param {string} text */
const rubricTable = (text) => {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('| Risk | The issue touches'));
  return lines.slice(start, start + 5);
};

describe('Define agents', () => {
  const planner = read('agents/planner.md');
  const doubter = read('agents/doubter.md');

  it('run on Opus, under the names the start skill uses', () => {
    assert.equal(frontmatter(planner).name, 'planner');
    assert.equal(frontmatter(planner).model, 'opus');
    assert.equal(frontmatter(doubter).name, 'doubter');
    assert.equal(frontmatter(doubter).model, 'opus');
  });

  it('the doubter can only read', () => {
    const tools = frontmatter(doubter).tools.split(/,\s*/);
    assert.deepEqual(tools.sort(), ['Glob', 'Grep', 'Read', 'Skill']);
    assert.match(doubter, /`agent-skills:doubt-driven-development`/);
  });

  it("the planner's rubric is the reference's, word for word", () => {
    const reference = rubricTable(read('skills/start/references/risk-rubric.md'));
    assert.equal(reference.length, 5);
    assert.match(reference[2] ?? '', /^\| \*\*high\*\* /);
    assert.deepEqual(rubricTable(planner), reference);
    assert.match(planner, /`agent-skills:planning-and-task-breakdown`/);
    assert.match(planner, /create-issues\.mjs" --plan \.factory\/plan\.json --check/);
  });
});

describe('the start skill', () => {
  const skill = read('skills/start/SKILL.md');

  it('runs steps 0 to 12 in order', () => {
    const steps = [...skill.matchAll(/^## (\d+)\. /gm)].map((m) => Number(m[1]));
    assert.deepEqual(steps, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('calls the Define skills in pipeline order, the doubter before the planner', () => {
    const order = [
      'factory:setup',
      'agent-skills:interview-me',
      'agent-skills:idea-refine',
      'agent-skills:spec-driven-development',
      'agent-skills:constraint-driven-development',
      'agent-skills:api-and-interface-design',
      'agent-skills:documentation-and-adrs',
      'factory:doubter',
      'factory:planner',
      'budget.mjs',
      'create-issues.mjs" --plan .factory/plan.json\n',
      'gh pr create',
      'wait-pr.mjs',
      'gate1-passed.mjs',
    ];
    let from = 0;
    for (const name of order) {
      const at = skill.indexOf(name, from);
      assert.ok(at >= 0, `${name} after position ${from}`);
      from = at;
    }
  });

  it('never skips the doubt review, and waits for gate 1 in the background', () => {
    assert.match(skill, /step 8 \(the doubt review\) is never skipped/);
    assert.match(skill, /## 8\. Doubt review \(never skipped\)/);
    assert.match(skill, /run_in_background: true/);
    assert.match(skill, /<!-- factory:reply -->/);
  });

  it('moves to a guarded session in the product repo once the repo exists', () => {
    assert.match(skill, /\*\*The guard must be on\.\*\*/);
    const step3 = skill.slice(skill.indexOf('## 3. '), skill.indexOf('## 4. '));
    assert.ok(
      step3.indexOf('/factory:start --continue') < step3.indexOf('setup-check.mjs" --product'),
      'the product checklist runs in the new session',
    );
  });

  it('has the references it links to', () => {
    const refs = readdirSync(
      new URL('../../plugins/factory/skills/start/references/', import.meta.url),
    ).sort();
    assert.deepEqual(refs, ['issue-format.md', 'pr-body.md', 'risk-rubric.md', 'sequence.md']);
    for (const ref of ['references/sequence.md', 'references/pr-body.md'])
      assert.ok(skill.includes(ref), ref);
  });
});

describe('the planner risk eval', () => {
  it('grades ten labelled issues covering every risk level', () => {
    const dir = new URL('../../plugins/factory/evals/planner-risk/graders/', import.meta.url);
    const graders = readdirSync(dir).filter((f) => f !== 'uses-planner.md');
    assert.equal(graders.length, 10);
    const levels = graders.map(
      (f) => /\\W\{0,6\}(\w+)\\b/.exec(readFileSync(new URL(f, dir), 'utf8'))?.[1],
    );
    for (const level of ['high', 'medium', 'low']) assert.ok(levels.includes(level), level);
    const prompt = read('evals/planner-risk/prompt.md');
    for (const f of graders) assert.ok(prompt.includes(`\`${f.replace('.md', '')}\``), f);
  });
});

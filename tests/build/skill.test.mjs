// @ts-check
// T38 and T41: the Build agents, skill and references say the same things as the code.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const PLUGIN = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
const read = (/** @type {string} */ path) =>
  readFileSync(`${PLUGIN}${path}`, 'utf8').replace(/\r\n/g, '\n');
/** @param {string} text */
const frontmatter = (text) => {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
  return Object.fromEntries(
    block.split('\n').map((line) => {
      const at = line.indexOf(':');
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    }),
  );
};

const SKILL = read('skills/build/SKILL.md');
const BUILD_JS = read('workflows/build.js');

describe('Build agents', () => {
  it('run the implementer and fixer on Sonnet, and leave the reviewer model to each call', () => {
    assert.equal(frontmatter(read('agents/implementer.md')).model, 'sonnet');
    assert.equal(frontmatter(read('agents/fixer.md')).model, 'sonnet');
    assert.equal(frontmatter(read('agents/reviewer.md')).model, undefined);
  });

  it('give the reviewer no way to change files', () => {
    const tools = frontmatter(read('agents/reviewer.md')).tools.split(/,\s*/);
    for (const tool of ['Write', 'Edit', 'Bash'])
      assert.ok(!tools.includes(tool), `reviewer has ${tool}`);
    assert.ok(tools.includes('Bash(node:*)'), 'the reviewer runs constraint-check.mjs');
  });

  it('merge only through the fixer, into develop, after the constraint check, never with --auto', () => {
    const fixer = read('agents/fixer.md');
    const check = fixer.indexOf('constraint-check.mjs" --pr <pr>');
    const merge = fixer.indexOf('gh pr merge <pr> --squash');
    assert.ok(check > 0 && merge > check, 'the constraint check runs before the merge');
    assert.match(fixer, /Never `--auto`/);
    assert.match(fixer, /gh issue close <n> --reason completed/);
    for (const other of ['implementer', 'reviewer']) {
      assert.doesNotMatch(read(`agents/${other}.md`), /gh pr merge \S/, `${other} merges`);
    }
  });

  it('check a push landed before reporting it, and clear in-progress on close (T36)', () => {
    for (const name of ['implementer', 'fixer'])
      assert.match(
        read(`agents/${name}.md`),
        /git rev-parse HEAD` (?:must )?equals? the SHA `git ls-remote origin refs\/heads\/<branch>`/,
        name,
      );
    assert.match(read('agents/fixer.md'), /gh issue edit <n> --remove-label factory:in-progress/);
  });

  it('never add a check on develop that fails while a secret is missing (T36)', () => {
    assert.match(read('agents/implementer.md'), /::warning::<NAME> isn't set/);
    assert.match(read('agents/implementer.md'), /gh secret set <NAME> --env staging/);
    assert.match(read('agents/reviewer.md'), /fails when a secret isn't set is\s+blocking/);
  });

  it("replace a leftover branch rather than taking it for another agent's work (CP6)", () => {
    const implementer = read('agents/implementer.md');
    assert.match(implementer, /If the branch already exists/);
    assert.match(implementer, /not\s+another agent at work/);
    assert.match(implementer, /add `-2` \(then `-3`, \.\.\.\) to the name until it's free/);
  });

  it('title each PR with the conventional-commit type the prompt gives (T36)', () => {
    assert.match(read('agents/implementer.md'), /--title "<the PR title the prompt gives>"/);
    assert.match(
      BUILD_JS,
      /PR title: \$\{quote\(`\$\{issue\.kind\}: \$\{issue\.title\} \(#\$\{issue\.number\}\)`\)\}/,
    );
    assert.match(
      read('agents/fixer.md'),
      /gh pr merge <pr> --squash --subject "<the merge subject the prompt gives>"/,
    );
  });

  it('build with the pipeline skills, in pipeline order', () => {
    const implementer = read('agents/implementer.md');
    const order = [
      'agent-skills:context-engineering',
      'agent-skills:source-driven-development',
      'agent-skills:test-driven-development',
      'agent-skills:incremental-implementation',
      'agent-skills:frontend-ui-engineering',
      'factory:verification-before-completion',
      'agent-skills:git-workflow-and-versioning',
    ];
    const at = order.map((skill) => implementer.indexOf(skill));
    assert.ok(
      at.every((i) => i > 0),
      `missing: ${order.filter((_, k) => (at[k] ?? -1) < 0)}`,
    );
    assert.deepEqual(
      [...at].sort((a, b) => a - b),
      at,
    );
  });
});

describe('/factory:build', () => {
  it('launches the factory:build workflow with an args object, after the preconditions', () => {
    const fm = frontmatter(SKILL);
    assert.equal(fm.name, 'build');
    for (const tool of ['Workflow', 'Bash(node:*)'])
      assert.ok(fm['allowed-tools'].includes(tool), tool);
    assert.doesNotMatch(fm['allowed-tools'], /gh pr merge/, 'the skill never merges');
    const plan = SKILL.indexOf('bin/build-plan.mjs');
    const launch = SKILL.indexOf('`name: "factory:build-workflow"`');
    assert.ok(plan > 0 && launch > plan);
    assert.match(SKILL, /JSON \*\*object\*\*, never as\na string/);
    assert.match(BUILD_JS, /^export const meta = \{\n {2}name: 'build-workflow',/);
  });

  it('refuses to build unguarded and records each run', () => {
    assert.match(SKILL, /\*\*The guard must be on\.\*\*/);
    assert.match(SKILL, /ledger\.mjs" run-start build/);
    assert.match(SKILL, /ledger\.mjs" run-end <runId>/);
    assert.match(SKILL, /block-issue\.mjs" <number>/);
  });

  it('links references that exist', () => {
    for (const [, path] of SKILL.matchAll(/\]\((references\/[\w-]+\.md)\)/g)) {
      assert.ok(existsSync(`${PLUGIN}skills/build/${path}`), path);
    }
  });

  it('documents the same review panel as build.js runs', () => {
    const panel = read('skills/build/references/review-panel.md');
    const skills = new Set([...BUILD_JS.matchAll(/'(agent-skills:[\w-]+)'/g)].map((m) => m[1]));
    assert.equal(skills.size, 6);
    for (const skill of skills) assert.ok(panel.includes(`\`${skill}\``), skill);
  });

  it('documents the review rounds and fix attempts build.js defaults to', () => {
    const steps = read('skills/build/references/per-issue.md');
    for (const name of ['reviewRounds', 'fixRounds', 'fixAttempts']) {
      const value = new RegExp(`positive\\(input\\.${name}, (\\d+)\\)`).exec(BUILD_JS)?.[1];
      assert.ok(value && steps.includes(`\`${name}\` (${value})`), name);
    }
  });

  it('documents every constraint-check rule', () => {
    const panel = read('skills/build/references/review-panel.md');
    const rules = new Set(
      [...read('bin/lib/constraint-check.mjs').matchAll(/rule: '([\w-]+)'/g)].map((m) => m[1]),
    );
    assert.equal(rules.size, 7);
    for (const rule of rules) assert.ok(panel.includes(`| \`${rule}\` |`), rule);
  });
});

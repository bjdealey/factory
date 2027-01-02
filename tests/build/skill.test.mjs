// @ts-check
// T38 and T41: the Build agents, skill and references say the same things as the code.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCommand } from '../../plugins/factory/scripts/gh.mjs';
import { PROTECTED } from '../../plugins/factory/scripts/lib/constraint-check.mjs';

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

  it('treat mobile screens as they do web ones', () => {
    const implementer = read('agents/implementer.md');
    assert.match(
      implementer,
      /frontend-ui-engineering` \(only for `area:web`, `area:mobile` and `area:extension`/,
    );
    assert.match(
      implementer,
      /`apps\/mobile\/`, has no staging address: don't look for one\. Neither has an extension, .*Otherwise/,
    );
    assert.match(implementer, /each new key screen a `testID` and a flow/);
    const panel = read('skills/build/references/review-panel.md');
    assert.match(
      panel,
      /accessibility-engineering` for `area:web`, `area:mobile` and `area:extension` issues/,
    );
  });

  it('keep an extension to its sample pages and its service worker', () => {
    const implementer = read('agents/implementer.md');
    const part = implementer.split('## A browser extension')[1]?.split('\n## ')[0] ?? '';
    assert.match(part, /each new key screen a flow .* and a sample page/);
    assert.match(part, /All contact with a site goes through the service worker/);
    assert.match(part, /never a copy of the\s+site's page/);
    const never = implementer.split('## Never')[1] ?? '';
    // What it says is what the constraint check refuses.
    for (const [said, path] of [
      ['`apps/extension/src/factory/`', 'src/factory/recorder.ts'],
      ['`apps/extension/e2e/factory/`', 'e2e/factory/extension.ts'],
      ['`apps/extension/playwright.config.ts`', 'playwright.config.ts'],
      ['`tsconfig*.json` in `apps/extension/`', 'tsconfig.json'],
      ['`build.mjs`', 'scripts/build.mjs'],
      ['`check-package.mjs`', 'scripts/check-package.mjs'],
      ['`e2e.mjs`', 'scripts/e2e.mjs'],
      ['`zip.mjs`', 'scripts/zip.mjs'],
    ]) {
      assert.ok(never.includes(said), said);
      assert.ok(
        PROTECTED.some(({ pattern }) => pattern.test(`apps/extension/${path}`)),
        path,
      );
    }
    const panel = read('skills/build/references/review-panel.md');
    for (const text of [/network call in a content script/, /an element that/, /a link or a form/])
      assert.match(panel, text);
  });

  it('build an issue with screens from its pages and pictures, without copying them', () => {
    const implementer = read('agents/implementer.md');
    const part = implementer.split('## An issue with screens')[1]?.split('\n## ')[0] ?? '';
    const text = part.replace(/\s+/g, ' ');
    assert.match(implementer, /"Screens" section, see "An issue with screens" first/);
    assert.match(text, /^ Only when the issue's body has a "Screens" section/);
    assert.match(text, /open each page and each picture listed there with the Read tool/);
    assert.match(text, /run `node "<plugin>\/scripts\/develop-design\.mjs"`/);
    assert.match(text, /names a page in `spec\/design\/`/);
    assert.match(text, /Don't copy the page's code/);
    assert.match(text, /Write a flow that uses each one and checks what it does/);
    assert.match(text, /- takeScreenshot: <screen>\.<state>/);
    assert.match(text, /Never change `spec\/design\/`/);
    assert.ok(PROTECTED.some(({ pattern }) => pattern.test('spec/design/shortlist.png')));
    assert.match(frontmatter(implementer).tools, /\bRead\b/);
  });

  it('have every reviewer open the pictures, and block on what is missing', () => {
    const reviewer = read('agents/reviewer.md');
    const text = reviewer.replace(/\s+/g, ' ');
    const { tools } = frontmatter(reviewer);
    assert.match(tools, /^Read,/);
    // It can't write a file, so a script puts develop's design where it can open it.
    assert.match(tools, /Bash\(node:\*\)/);
    assert.match(
      text,
      /has a "Screens" section, or names a page in `spec\/design\/`,\*\* run `node "<plugin>\/scripts\/develop-design\.mjs"`, whatever your lens/,
    );
    assert.ok(existsSync(`${PLUGIN}scripts/develop-design.mjs`));
    assert.match(text, /open each file that the issue lists with the Read tool, the pictures too/);
    const blocking = text.split('- **blocking:**')[1].split('- **nit:**')[0];
    assert.match(blocking, /an element or a state of the picture that the PR doesn't build/);
    assert.match(blocking, /a control under "Controls" that is missing or doesn't do what/);
    assert.match(blocking, /a control that no flow uses, or whose flow doesn't check what it does/);
    // Its rule to report only what the diff shows would hide what isn't there.
    assert.match(text, /What a screen lacks is the exception to both/);
    const panel = read('skills/build/references/review-panel.md');
    assert.match(panel, /## An issue with screens\n/);
    assert.match(panel, /"Screens" section, or names a page in `spec\/design\/`/);
    // Without the pictures it can't clear the PR.
    assert.match(
      text,
      /exits 1, .* return a blocking finding .* never review without the pictures/,
    );
  });

  it('give the reviewer no way to change files', () => {
    const tools = frontmatter(read('agents/reviewer.md')).tools.split(/,\s*/);
    for (const tool of ['Write', 'Edit', 'Bash'])
      assert.ok(!tools.includes(tool), `reviewer has ${tool}`);
    assert.ok(tools.includes('Bash(node:*)'), 'the reviewer runs constraint-check.mjs');
  });

  it('merge only through the fixer, and it only with merge-pr.mjs', () => {
    const fixer = read('agents/fixer.md');
    assert.match(fixer, /This is the only way you merge/);
    assert.match(fixer, /never use `gh pr merge` or `gh api`\s+instead/);
    // Exit 1 is a refusal, 4 isn't an answer, and 0 also means an earlier attempt merged it.
    assert.match(fixer, /Exit 0: merged, now or in an earlier attempt\. Carry on/);
    assert.match(fixer, /Exit 1: refused[\s\S]*return `red`[\s\S]*and `error` with it otherwise/);
    assert.match(fixer, /Exit 4: [\s\S]*return `error`/);
    assert.match(fixer, /gh\.mjs" issue close <n> --reason completed/);
    // Checks that haven't started aren't red, and a refusal that sticks to a commit needs a new one.
    assert.match(fixer, /"no checks reported": then none\s+have started, which isn't a failure/);
    assert.match(fixer, /previous attempt says the merge was\s+refused because a check failed/);
    assert.match(fixer, /Once it's merged, return `merged`/);
    const merge = read('scripts/merge-pr.mjs');
    assert.match(merge, /inspect: \(\) => constraints\(repo, pr\)/, 'it runs the constraint check');
    for (const other of ['implementer', 'reviewer']) {
      assert.doesNotMatch(read(`agents/${other}.md`), /pr merge|merge-pr/, `${other} merges`);
    }
  });

  it('reach GitHub only with commands that also work in a cloud session', () => {
    const files = ['agents/fixer.md', 'agents/implementer.md', 'agents/reviewer.md'];
    for (const path of [...files, 'skills/build/SKILL.md']) {
      const text = read(path)
        // The one mention that isn't a use: what the fixer must never run.
        .replace('never use `gh pr merge` or `gh api`', '');
      assert.doesNotMatch(text, /\bgh (?:pr|issue|run|api|variable|workflow|release)\b/, path);
      assert.match(text, /scripts\/gh\.mjs"/, path);
      // What gh.mjs refuses would fail in every build.
      for (const [, command] of text.matchAll(/scripts\/gh\.mjs" ([^`]+)`/g)) {
        const args = [...command.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
        const filled = args.map((a) => a.replace(/^<(?:n|pr|run)>$/, '5'));
        assert.doesNotThrow(() => parseCommand(filled), `${path}: ${command}`);
      }
    }
  });

  it('push the branch and open the PR before review, so a lost session loses nothing', () => {
    const implementer = read('agents/implementer.md');
    const push = implementer.indexOf('push, and open the PR into `develop`');
    assert.ok(push > 0 && implementer.indexOf('pr create --base develop') > push);
    const [implement, review] = [
      "agentType: 'factory:implementer'",
      "agentType: 'factory:reviewer'",
    ];
    const at = BUILD_JS.indexOf(implement);
    assert.ok(at > 0 && BUILD_JS.indexOf(review) > at, 'the workflow implements before it reviews');
  });

  it("take staging's address from preview-web.mjs, and never write it in public", () => {
    const implementer = read('agents/implementer.md');
    assert.match(
      implementer,
      /STAGING_URL=\$\(node "<plugin>\/scripts\/preview-web\.mjs" --print-url\)/,
    );
    assert.match(implementer, /never write a Railway URL into a commit, PR or comment/);
  });

  it('check a push landed before reporting it, and clear in-progress on close (T36)', () => {
    for (const name of ['implementer', 'fixer'])
      assert.match(
        read(`agents/${name}.md`),
        /git rev-parse HEAD` (?:must )?equals? the SHA `git ls-remote origin refs\/heads\/<branch>`/,
        name,
      );
    assert.match(
      read('agents/fixer.md'),
      /gh\.mjs" issue edit <n> --remove-label factory:in-progress/,
    );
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
      /merge-pr\.mjs" <pr> --repo <repo> --subject "<the merge subject the prompt gives>"/,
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
    const plan = SKILL.indexOf('scripts/build-plan.mjs');
    const launch = SKILL.indexOf('`name: "factory:build-workflow"`');
    assert.ok(plan > 0 && launch > plan);
    assert.match(SKILL, /JSON \*\*object\*\*, never as\na string/);
    assert.match(BUILD_JS, /^export const meta = \{\n {2}name: 'build-workflow',/);
  });

  it('passes on warnings, and who presses the button when a draft stays a draft', () => {
    assert.match(SKILL, /`warnings`\. Tell the user each warning/);
    assert.match(SKILL, /`ifItFails` fails, tell the user that text, which has the PR's link/);
  });

  it('refuses to build unguarded and records each run', () => {
    assert.match(SKILL, /\*\*The guard must be on\.\*\*/);
    assert.match(
      SKILL,
      /ledger\.mjs" run-start build --issues <[^>]+> --limit <args\.maxAgentCalls>/,
    );
    assert.match(
      SKILL,
      /The budget is the owner's\.\*\* Pass `--max-agent-calls` only when the user typed/,
    );
    const launch = SKILL.split('## 2. ')[1].split('## 3. ')[0];
    for (const field of ['expected', 'limit', 'approved', 'used', 'usedIsExact', 'enough'])
      assert.ok(launch.includes(`\`${field}\``), field);
    assert.match(
      SKILL,
      /If it fails, no run started[\s\S]*Never launch the workflow without a run id/,
    );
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
      [...read('scripts/lib/constraint-check.mjs').matchAll(/rule: '([\w-]+)'/g)].map((m) => m[1]),
    );
    assert.equal(rules.size, 8);
    for (const rule of rules) assert.ok(panel.includes(`| \`${rule}\` |`), rule);
  });
});

describe("an extension's agents", () => {
  const agent = (/** @type {string} */ name) =>
    readFileSync(new URL(`../../plugins/factory/agents/${name}.md`, import.meta.url), 'utf8');

  it('look for Chromium with the Playwright of the folder they work in, not of the main checkout', () => {
    assert.match(agent('tester'), /browsers\.mjs" --channel chromium "<preview folder>"`/);
    const implementer = agent('implementer');
    assert.match(implementer, /browsers\.mjs" --channel chromium \.`/);
    // Only the app has Playwright, so the root's `pnpm exec playwright` is another one, or none.
    assert.doesNotMatch(implementer, /`pnpm exec playwright/);
    assert.match(implementer, /pnpm --filter \.\/apps\/extension exec playwright install chromium/);
  });

  it('run Verify by the path of a protected script', () => {
    const text = agent('tester').split('## A browser extension')[1].split('\n## ')[0];
    assert.equal(
      text.match(/EXTENSION_DIR="<dist>" node apps\/extension\/scripts\/e2e\.mjs/g)?.length,
      2,
    );
    assert.doesNotMatch(text, /EXTENSION_DIR="<dist>" pnpm/);
  });
});

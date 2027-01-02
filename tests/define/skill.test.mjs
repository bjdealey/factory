// @ts-check
// T34 and T35: the planner and doubter agents, the start skill's step order, and the planner
// risk eval. Structural checks; the eval itself runs with `claude plugin eval`.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseCommand } from '../../plugins/factory/scripts/gh.mjs';
import { MATCH, STATES } from '../../plugins/factory/scripts/lib/design.mjs';
import { PROTECTED } from '../../plugins/factory/scripts/lib/constraint-check.mjs';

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
    assert.match(planner, /create-issues\.mjs" --plan <plan> --check/);
  });
});

describe('the start skill', () => {
  const skill = read('skills/start/SKILL.md');
  const setup = read('skills/start/references/setup.md').replace(/\s+/g, ' ');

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
      'create-issues.mjs" --plan spec/cycles/<slug>/plan.json --cycle <slug>\n',
      'budget.mjs" --plan spec/cycles/<slug>/plan.json --cycle <slug> --issues',
      'gh.mjs" pr create',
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
  });

  it('moves to a guarded session in the product repo once the repo exists', () => {
    assert.match(skill, /\*\*The guard must be on\.\*\*/);
    const step3 = skill.slice(skill.indexOf('## 3. '), skill.indexOf('## 4. '));
    assert.ok(
      step3.indexOf('/factory:start --continue') < step3.indexOf('setup-check.mjs" --product'),
      'the product checklist runs in the new session',
    );
  });

  const step = (/** @type {number} */ n) =>
    skill
      .slice(skill.indexOf(`\n## ${n}. `), skill.indexOf(`\n## ${n + 1}. `))
      .replace(/\s+/g, ' ');

  it('gives the steps in a cloud session too, where each is the word of the owner', () => {
    assert.match(
      step(3),
      /\*\*In a cloud session\*\* it checks nothing, and each step is confirmed/,
    );
    assert.match(setup, /\*\*In a cloud session\*\* no command can check a step/);
    assert.match(setup, /Never say there that a step was checked/);
    assert.match(setup, /needs a tool or a sign-in that isn't here.*`\/factory:start --continue`/);
    assert.match(read('skills/start/references/sequence.md'), /In a cloud session it can't check/);
  });

  it('in a cloud session starts with the doctor, and on a computer with the setup check', () => {
    const [computer, cloud] = step(0).split('**In a cloud session**');
    assert.match(computer, /setup-check\.mjs" ``` If it isn't all done, invoke `factory:setup`/);
    assert.match(
      cloud,
      /run this instead.*doctor\.mjs" ``` On exit 0, go on.*On exit 1, .* stop\./,
    );
    assert.doesNotMatch(cloud, /setup-check/);
  });

  it('in a cloud session with no repo makes none, and says how to go on', () => {
    const text = step(3);
    const [cloud, computer] = text.split(' On a computer: ');
    assert.match(cloud, /don't run `new-repo\.mjs`/);
    const parts = ['Add a README', 'new cloud session on that repo', '/factory:start "<idea>"'];
    const at = parts.map((part) => cloud.indexOf(part));
    assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], String(at));
    assert.match(computer, /new-repo\.mjs" --name <name>/);
    assert.match(computer, /add `--app-id <identifier> --stores <ios,android>`/);
  });

  it('offers to convert a repo with code, before any interview, and only the owner merges', () => {
    const text = read('skills/start/references/convert.md').replace(/\s+/g, ' ');
    const order = [
      'status.mjs" --json',
      '## Ask one question',
      '## The interview',
      '**read the existing code first**',
      'adopt-repo.mjs" --platforms',
      '**they** merge it, never you',
      '## After the merge',
      'adopt-repo.mjs" --finish',
      'factory/spec origin/main',
    ];
    const at = order.map((part) => text.indexOf(part));
    assert.ok(
      at.every((n, i) => n > (at[i - 1] ?? -1)),
      String(at),
    );
    for (const state of ['open', 'merged', 'define', 'closed'])
      assert.match(text, new RegExp(`\\| ..adoption.*"${state}"`), state);
    assert.match(text, /In a cloud session, don't offer the second/);
    assert.match(text, /--app-id <identifier> --stores <ios,android>/);
    assert.match(skill, /Another git repo, with its `origin` on GitHub.*do step 0/);
  });

  it("holds an adopted repo's interview once, and takes no request in its first cycle for a feature", () => {
    const sequence = read('skills/start/references/sequence.md').replace(/\s+/g, ' ');
    assert.match(sequence, /step 1 is done when `spec\/INTENT\.md` is on `origin\/main`: never/);
    const flat = skill.replace(/\s+/g, ' ');
    assert.match(flat, /has `existing` in `\.factory\/product\.json`: run the rebuild below first/);
    assert.match(flat, /this is no feature: do what `--continue` does/);
    assert.match(flat, /stage `define` and .* has `existing`,.*"After the merge" in/);
  });

  it('asks about the look first, and keeps the answer', () => {
    const text = step(1);
    const look = text.indexOf('**Ask about the look first.**');
    assert.ok(look > 0 && look < text.indexOf('**Platform:**'));
    assert.match(
      text,
      /Your first question about the product is what it should feel like, and what it should sit beside or resemble\. The answer goes in the intent file/,
    );
  });

  it("asks only what is the owner's, and settles the technical rest without a question", () => {
    const text = step(1);
    assert.match(
      text,
      /\*\*Ask only what is theirs to decide:\*\* what it does, how it looks, who it's for, what costs money, what it may reach and what can't be undone/,
    );
    assert.match(
      text,
      /\*\*Settle the rest yourself, without a question:\*\* storage, libraries, structure, limits and names/,
    );
    assert.match(text, /\*\*Name and title:\*\* choose both/);
    assert.match(
      text,
      /costs money, or could lose what they put in,\*\* ask about that in plain words, never about the technology.*"Is it fine if clearing your browser loses the list\?" Only when it's a real choice: a way that is free and safe is simply taken/,
    );
    assert.doesNotMatch(text, /which you decide/);
    assert.match(step(2), /its questions too are only of step 1's kind/);
    assert.match(step(4), /Ask only what step 1 says is theirs/);
    assert.match(step(5), /Ask nothing here/);
    for (const old of [/Clarifying questions are allowed/, /clarifying questions while/])
      assert.doesNotMatch(skill.replace(/\s+/g, ' '), old);
    const feature = read('skills/start/references/feature.md').replace(/\s+/g, ' ');
    assert.match(
      feature,
      /ask only what the request and the repo leave open and step 1 of the skill/,
    );
    const convert = read('skills/start/references/convert.md').replace(/\s+/g, ' ');
    assert.match(convert, /Decide yourself what the product reuses from the code/);
  });

  it('starts from the look that a product or a repo has', () => {
    const feature = read('skills/start/references/feature.md').replace(/\s+/g, ' ');
    assert.match(
      feature,
      /The look is the product's own: ask about it only when the request changes it/,
    );
    assert.match(feature, /what they can do, "Look", how it's checked/);
    const convert = read('skills/start/references/convert.md').replace(/\s+/g, ' ');
    assert.match(
      convert,
      /The look is still your first question: keep it, or what should it be like\?/,
    );
  });

  it('shows what it settled in the spec PR, where a comment changes it', () => {
    const body = read('skills/start/references/pr-body.md').replace(/\s+/g, ' ');
    assert.match(
      body,
      /## Decided for you You weren't asked about these\. To change one, comment on this PR\. <one line each, in plain words.*> ## Issues/,
    );
    assert.match(body, /and "Assumptions" in tasks\/plan\.md, and add what's missing/);
    assert.match(step(1), /one line in plain words under "Decided for you" in the intent file/);
    assert.match(
      skill.replace(/\s+/g, ' '),
      /Nothing else asks; decide, and add it to "Decided for you"/,
    );
    assert.match(/^\| `comment` \|.*$/m.exec(skill)?.[0] ?? '', /"Decided for you"/);
    assert.match(
      read('skills/start/references/feature.md').replace(/\s+/g, ' '),
      /"Decided for you" in `spec\/features\/<slug>\.md`/,
    );
  });

  it('settles the platform, and for an app its stores and identifier, with what cannot be undone', () => {
    const text = step(1);
    assert.match(text, /a phone app \(`mobile`, made with Expo\)/);
    assert.match(text, /can never change once a store has the app/);
    assert.match(
      text,
      /\*\*Before they choose iOS, say\*\* that its signing keys are made once in a/,
    );
    assert.doesNotMatch(skill, /Record mobile/);
    assert.match(step(3), /`mobile\.expoProject` or `mobile\.ascApp` .* on `<branch>`, and commit/);
    assert.match(step(3), /its stores come from `\.factory\/product\.json`/);
  });

  it('settles the sites and permissions of an extension, and says first that it has no store', () => {
    const text = step(1);
    assert.match(text, /\*\*Before they choose an extension, say\*\* that there's no store/);
    assert.match(text, /installs and updates by hand/);
    assert.match(text, /\*\*For `extension` only\*\*, two more, one question each/);
    assert.match(text, /If one has `\*\.`, say that it takes in every host under that name/);
    assert.match(text, /a path after the host limits only where its script runs/);
    assert.ok(text.indexOf('**Sites:**') < text.indexOf('**Permissions:**'));
    assert.match(step(0), /add `--platforms extension` to that command, and don't ask for them/);
    assert.match(step(3), /--sites "<site>,<site>"/);
    assert.match(step(4), /what each does when the page isn't as expected/);
    assert.match(step(6), /what it stores, how a later version reads that/);
    assert.match(step(6), /compare what the spec needs with what its package check allows/);
    assert.match(step(11), /Push, then write the body/);
    assert.match(step(11), /for an extension starts with what `extension-access\.mjs` prints/);
    assert.match(
      skill.slice(skill.indexOf('\n## 12. ')).replace(/\s+/g, ' '),
      /For an extension, when the sites or permissions change, .* before the wait starts again/,
    );
    assert.match(
      read('skills/start/references/feature.md').replace(/\s+/g, ' '),
      /For a mobile product or an extension .*, skip the check of staging/,
    );
  });

  it('refuses an extension in a repo with code before it asks or runs anything', () => {
    const text = read('skills/start/references/convert.md').replace(/\s+/g, ' ');
    const at = text.indexOf("**don't offer to convert it, run nothing and change nothing**");
    assert.ok(at > 0 && at < text.indexOf('## Ask one question'));
    assert.match(text, /For `extension`, add `--sites "<site>,<site>"`/);
  });

  it("has the planner know an extension's protected files, as the check has them", () => {
    const planner = read('agents/planner.md').replace(/\s+/g, ' ');
    assert.match(planner, /the area `extension`/);
    const never = /For a browser extension, also never plan changes to .*?review blocks them/.exec(
      planner,
    )?.[0];
    for (const file of [
      ...['.factory/product.json', 'apps/extension/src/factory/', 'apps/extension/e2e/factory/'],
      ...['playwright.config.ts', 'tsconfig*.json', 'build.mjs', 'check-package.mjs', 'e2e.mjs'],
      'zip.mjs',
    ])
      assert.ok(never?.includes(file), file);
    for (const file of [
      'src/factory/a.ts',
      'e2e/factory/a.ts',
      'playwright.config.ts',
      'scripts/e2e.mjs',
    ])
      assert.ok(
        PROTECTED.some(({ pattern }) => pattern.test(`apps/extension/${file}`)),
        file,
      );
    assert.match(read('agents/doubter.md'), /\*\*For a browser extension\*\*/);
    assert.match(
      read('skills/start/references/issue-format.md').replace(/\s+/g, ' '),
      /`pnpm build && pnpm e2e -- <flow>`/,
    );
  });

  it('has the planner and doubter know an app, and what no plan may change', () => {
    const planner = read('agents/planner.md').replace(/\s+/g, ' ');
    const doubter = read('agents/doubter.md');
    for (const text of [planner, doubter]) assert.match(text, /`apps\/mobile`/);
    assert.match(planner, /the area `mobile`/);
    const never = /never plan changes to `mobile-preview\.yml`[^:]*/.exec(planner)?.[0] ?? '';
    for (const file of ['.factory/product.json', 'apps/mobile/eas.json'])
      assert.ok(never.includes(file), file);
    assert.match(planner, /Never plan to remove or rewrite them/);
    assert.match(
      read('skills/start/references/feature.md').replace(/\s+/g, ' '),
      /For a mobile product .*, skip the check of staging .* For any other, in a cloud session/,
    );
  });

  it('keeps what a new session needs on the branch, each step before the next', () => {
    const sequence = read('skills/start/references/sequence.md');
    const planner = read('agents/planner.md');
    const prompt = read('evals/define-doubt-kept/prompt.md');
    const format = read('skills/start/references/issue-format.md');
    for (const text of [skill, sequence, planner, prompt, format])
      assert.doesNotMatch(text, /\.factory\/(?:doubt|plan)\.json/);
    for (const name of ['doubt', 'plan', 'approval']) {
      assert.ok(skill.includes(`spec/cycles/<slug>/${name}.json`), name);
      assert.match(sequence, new RegExp(`cycles/<slug>/${name}\\.json\` is listed`));
    }
    assert.match(skill, /\*\*Commit and push after each step\*\*, before the next begins/);
    // A step isn't done because main has its file from an earlier cycle.
    assert.match(sequence, /git diff --name-only origin\/main\.\.\.HEAD/);
    assert.doesNotMatch(sequence, /is committed|is on `/);
    const comment = /^\| `comment` \|.*$/m.exec(skill)?.[0] ?? '';
    assert.match(comment, /issues, `approval\.json`, .* and the PR body .* before the wait starts/);
  });

  it('rebuilds the ledger before it carries on, and has a way out without an approval', () => {
    const cycle = skill.slice(skill.indexOf('## The cycle'), skill.indexOf('## Rules for'));
    const rebuild = cycle.indexOf('ledger.mjs" rebuild');
    assert.ok(rebuild > 0 && rebuild < cycle.indexOf('gh.mjs" pr list'));
    assert.match(cycle.replace(/\s+/g, ' '), /factory\/spec` prints a branch, .* with `--new`/);
    assert.match(skill, /exit 1 with `noApproval`, .*"Merged without an approval" in \[feature/);
    assert.match(read('skills/start/references/feature.md'), /^## Merged without an approval$/m);
  });

  it('says in the PR what merging lets Build spend', () => {
    const body = read('skills/start/references/pr-body.md').replace(/\s+/g, ' ');
    assert.match(body, /lets Build use at most <buildBudget> agent calls/);
    assert.match(body, /share for the estimate and for that number/);
  });

  it('shows in the PR which tests merging lets Build remove', () => {
    const body = read('skills/start/references/pr-body.md').replace(/\s+/g, ' ');
    assert.match(
      body,
      /## Issues .*<the `removes` that budget\.mjs printed [^>]*Leave it out when nothing is removed[^>]*> ## Known risks/,
    );
    assert.match(step(10), /--issues <numbers>/);
    assert.match(step(11), /`markdown` and `removes` from the last budget run/);
    assert.match(/^\| `comment` \|.*$/m.exec(skill)?.[0] ?? '', /"Tests this removes"/);
  });

  it('has the references it links to', () => {
    const refs = readdirSync(
      new URL('../../plugins/factory/skills/start/references/', import.meta.url),
    ).sort();
    assert.deepEqual(refs, [
      'convert.md',
      'design.md',
      'feature.md',
      'issue-format.md',
      'pr-body.md',
      'risk-rubric.md',
      'sequence.md',
      'setup.md',
    ]);
    for (const ref of [
      'references/design.md',
      'references/feature.md',
      'references/sequence.md',
      'references/pr-body.md',
      'references/setup.md',
    ])
      assert.ok(skill.includes(ref), ref);
  });
});

describe("the owner's setup, before Gate 1", () => {
  const flat = (/** @type {string} */ path) => read(path).replace(/\s+/g, ' ');
  const skill = flat('skills/start/SKILL.md');
  const setup = flat('skills/start/references/setup.md');
  const body = flat('skills/start/references/pr-body.md');
  const feature = flat('skills/start/references/feature.md');
  const part = (/** @type {string} */ from, /** @type {string} */ to) =>
    skill.slice(skill.indexOf(from), skill.indexOf(to));
  /** Each in this text, one after the other. @param {string} text @param {string[]} parts */
  const inOrder = (text, parts) => {
    let from = 0;
    for (const wanted of parts) {
      const at = text.indexOf(wanted, from);
      assert.ok(at >= 0, `${wanted} after position ${from}`);
      from = at;
    }
  };

  it('opens every spec PR as a draft, and marks it ready only after the design and the setup', () => {
    const step = part('## 11. ', '## 12. ');
    inOrder(step, [
      'check-design.mjs" --make',
      'pr create --draft --base main --head factory/spec ',
      '--record <slug> --json',
      '**Mark it ready only when `check-design.mjs` and `--record` have both exited 0**',
      'gh.mjs" pr ready <number>',
      'press "Ready for review"',
      'ledger.mjs" gate gate1 pending',
    ]);
    for (const file of ['SKILL.md', 'references/feature.md', 'references/pr-body.md'])
      for (const [command] of flat(`skills/start/${file}`).matchAll(/gh\.mjs" pr create [^`]*/g))
        assert.match(command, / --draft /, file);
    // The gate is recorded in one place.
    assert.equal(skill.split('gate gate1 pending').length, 2);
    // A draft after a comment is marked ready by the same rule, and a feature's too.
    assert.match(body, /Once `check-design\.mjs` exits 0, and `--record` too, .*mark the PR ready/);
    assert.match(feature, /Mark it ready only when both have exited 0/);
    assert.match(
      part('## The cycle', '## Rules for'),
      /`isDraft` is true.*never wait for the merge/,
    );
  });

  it('gives one step alone, with its page and what to see, and checks it before the next', () => {
    inOrder(setup, [
      '--record <slug> --json',
      '**One step in a message, and no other.**',
      '`do`',
      '`link`',
      '`see`',
      'end your turn',
      'run the command again',
    ]);
    assert.match(
      setup,
      /say only that more follow: don't list, name or describe them, and never call this one the last/,
    );
  });

  it('says what each exit code of --record is, as the script has it', () => {
    const usage = read('scripts/setup-check.mjs').split('exit codes:')[1].split('`;')[0];
    const codes = [...usage.matchAll(/(?:^|,)\s*(\d) /g)].map((m) => m[1]);
    assert.deepEqual(codes, ['0', '1', '2', '4']);
    const rows = [...read('skills/start/references/setup.md').matchAll(/^\| (\d) \|/gm)];
    assert.deepEqual(
      rows.map((m) => m[1]),
      codes,
    );
  });

  it('has Claude do what it may, and leaves the sign-in, payment, terms and secrets to the owner', () => {
    assert.match(setup, /\*\*Do every step yourself that you may\.\*\*/);
    assert.match(setup, /a sign-in, a payment, terms to agree to, or a secret/);
    assert.match(setup, /If the session has a browser .*open the page/);
    assert.match(setup, /\*\*A secret never goes through you\.\*\*/);
    assert.match(setup, /don't read the page or take a picture of it/);
  });

  it('confirms a step that gives a value only once the value is in the settings and pushed', () => {
    inOrder(setup, [
      '`mobile.expoProject`',
      '`mobile.ascApp`',
      '**Write the value first, and confirm the step after that.**',
      'run `--confirm` again',
      '**push**',
    ]);
  });

  it('lets a step wait only for someone else, and makes the iOS keys from the spec branch', () => {
    assert.match(setup, /\*\*Only a step that someone else must act on can wait\.\*\*/);
    assert.match(setup, /never because the owner would rather do it later/);
    assert.match(
      setup,
      /`ios-signing-keys`.*from `<branch>`.*before Gate 1.*If it fails.*`waiting`/,
    );
    for (const file of [
      'SKILL.md',
      ...['setup', 'sequence', 'feature', 'pr-body', 'convert'].map((f) => `references/${f}.md`),
    ])
      for (const old of [
        /can stay open/,
        /stays? open, on a computer/,
        /still open\b.*release PR/,
        /only after the spec PR has merged/,
        /before they merge the release PR/,
        /setup steps couldn't be checked/,
      ])
        assert.doesNotMatch(flat(`skills/start/${file}`), old, file);
  });

  it('makes a ready PR a draft before a wait ends, and ready again only by the rule of step 11', () => {
    const text = setup.slice(setup.indexOf('## A step that waits'), setup.indexOf('## In a cloud'));
    inOrder(text, [
      '**When a wait ends while the spec PR is open**',
      '**First make the PR a draft**',
      'gh.mjs" pr ready <number> --undo',
      'If GitHub refuses, ask the owner not to merge it until you say so',
      'write its value',
      'run its `confirm` command',
      'until `--record` exits 0',
      'mark it ready again as step 11 says',
      'start the wait of step 12 again',
    ]);
    assert.match(text, /whenever `--record` exits 1 while the PR is ready/);
    assert.doesNotThrow(() => parseCommand(['pr', 'ready', '5', '--undo']));
  });

  it('looks at the labels with a command that there is, and says whose word is recorded', () => {
    const command = /gh\.mjs" (label list [^`]*?)`/.exec(setup)?.[1] ?? assert.fail('no command');
    assert.doesNotThrow(() => parseCommand(command.split(' ')));
    assert.match(body, /on your word, or for Claude's own steps on what it saw/);
    assert.match(setup, /the owner's word is recorded, or for your own steps what you saw/);
  });

  it('leaves the setup out only for a product that was released and has no record', () => {
    const table = /\| 3 Repo and setup \|[^|]*\|/.exec(feature)?.[0] ?? '';
    const last = feature.slice(feature.indexOf('## Step 11'), feature.indexOf('## Step 12'));
    for (const text of [table, last]) assert.match(text, /was released and has no record/);
    assert.match(feature, /\*\*It prints nothing, and the product was released:\*\*/);
    assert.match(feature, /\*\*It prints nothing, and it never was:\*\*/);
  });

  it('lists what waits in the spec PR, and which of it needs one more PR of the owner', () => {
    assert.match(body, /## Known risks .* ## Setup .* ## Budget/);
    assert.match(body, /waits for <`waitsFor`>/);
    assert.match(body, /`gives`.*one more PR for you to merge/);
    const ship = flat('skills/ship-mobile/SKILL.md');
    inOrder(ship, [
      'origin/develop',
      'label create factory:owner-merge',
      '--base develop',
      '--label factory:owner-merge',
      '**They** merge it',
    ]);
    const made = /gh\.mjs" (label create .*?) ```/.exec(ship)?.[1] ?? '';
    const args = [...made.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
    assert.doesNotThrow(() => parseCommand(args));
    // GitHub refuses a longer one.
    assert.ok((args[args.indexOf('--description') + 1] ?? '').length <= 100);
  });

  it('holds nothing for what only Operate needs, and still says that it is there', () => {
    assert.match(setup, /Steps that only Operate needs aren't in the record, and hold nothing/);
    assert.match(part('## 12. ', '| `event` |'), /Operate/);
  });

  it("starts a feature from the last cycle's record, and leaves an older product as it was", () => {
    inOrder(feature, [
      'gh.mjs" pr create --draft',
      '## The setup',
      'origin/main -- "spec/cycles/*/setup.json"',
      '**It prints nothing, and the product was released:**',
      'from before the factory kept this record',
      '**It prints a file:**',
    ]);
    assert.match(feature, /\| 3 Repo and setup \| [^|]*--record/);
  });

  it('is told the same by the other skills', () => {
    assert.match(flat('skills/_shared/pipeline.md'), /the spec PR is marked ready: `gate1`/);
    for (const file of ['setup', 'ship-web', 'ship-mobile'])
      assert.match(flat(`skills/${file}/SKILL.md`), /--record/, file);
    assert.doesNotMatch(read('skills/setup/SKILL.md'), /factory:define/);
  });
});

describe('drawing the key screens', () => {
  const design = read('skills/start/references/design.md').replace(/\s+/g, ' ');
  const critic = read('agents/design-critic.md');
  const section = (/** @type {number} */ n) =>
    design.slice(
      design.indexOf(` ## ${n}. `),
      n < 5 ? design.indexOf(` ## ${n + 1}. `) : undefined,
    );
  /** Each in this text, one after the other. @param {string} text @param {string[]} parts */
  const inOrder = (text, parts) => {
    let from = 0;
    for (const part of parts) {
      const at = text.indexOf(part, from);
      assert.ok(at >= 0, `${part} after position ${from}`);
      from = at;
    }
  };

  it('measures and rebuilds one real screen before it draws its own, and then has it judged', () => {
    inOrder(design, [
      '## 1. Find one reference',
      '## 2. Measure it',
      'measure-design.mjs" --reference ',
      '## 3. Rebuild it until it matches',
      'Write `spec/design/reference.json`',
      "## 4. Draw the product's screens",
      'check-design.mjs" --make',
      '## 5. The critic',
      'factory:design-critic',
    ]);
  });

  it('finds the reference without the owner, in a library or on a public page', () => {
    assert.match(design, /\*\*Never ask the owner for a reference\*\*/);
    inOrder(section(1), [
      'If the session has a connector to a library of real app screens',
      "**Otherwise,** use a shipped product's own public page",
      'browsers.mjs" --picture "<address or file>"',
      "if the product has no pictures, don't take a screen that lives from them",
    ]);
    assert.doesNotMatch(design, /PLAYWRIGHT_BROWSERS_PATH|cli\.js/);
  });

  it('keeps the reference and the rebuild out of the repo, and reuses only the measurements', () => {
    assert.match(
      design,
      /stay in `\.factory\/design\/`, which git ignores\. Never commit them, and never copy anything of another product into `spec\/design\/`: no picture, icon, text, name, logo or artwork, and no code of the rebuild/,
    );
    for (const [, file] of design.matchAll(/(\S*(?:reference|rebuild|parts)\.(?:png|html|json))/g))
      assert.match(file, /\.factory\/design\/|spec\/design\/reference\.json/, file);
    const ignored = read('templates/common/_gitignore').split(/\r?\n/);
    assert.ok(ignored.includes('.factory/*'));
    assert.ok(!ignored.some((line) => /^!\.factory\/(?:design|\*)/.test(line)));
  });

  it('stops after three tries each with two references, with the limits that the script has', () => {
    const text = section(3);
    assert.match(
      text,
      /Three tries for a reference, then take another reference, once, with three more tries/,
    );
    assert.match(text, /\*\*Never make it match by changing the parts\.\*\*/);
    const { parts, share, limit } = MATCH;
    assert.ok(text.includes(`at least ${parts} parts, and ${share * 100}% of them within`));
    assert.ok(text.includes(`more than ${limit} pixels off`));
  });

  it("keeps a product's own look, and goes on without the reference's picture in a new clone", () => {
    const start = design.slice(design.indexOf('## Where to start'), design.indexOf('## 1. '));
    inOrder(start, [
      "| `spec/design/reference.json`, and the request doesn't change the look | Step 4",
      "no such file, and the look stays (every product from before this) | **The product's own look**",
      '| Anything else | Step 1 |',
      '**In a new clone** `.factory/design/` is empty, also with `--continue`.',
      "compare with `measures`, and tell the critic that its picture isn't available",
      'the source is its own main screen',
      'skip step 3',
    ]);
    const own = JSON.parse(/\{ "source".*?\} \}/.exec(start)?.[0] ?? '');
    assert.equal(own.source.product, '<this product>');
    assert.ok(own.why && own.measures && !own.match);
    assert.match(section(5), /or "its picture isn't available">, with these measurements/);
    assert.match(critic, /also when its picture isn't available/);
  });

  it('shows screens.json as it is, and what to do with a part that the product lacks', () => {
    const text = section(4);
    const { screens, dark } = JSON.parse(/\{ "screens".*?"dark": true \}/.exec(text)?.[0] ?? '');
    assert.equal(dark, true);
    assert.deepEqual(Object.keys(screens[0].states), STATES);
    assert.equal(screens[0].states['nothing-found'], null);
    assert.ok(screens[0].why['nothing-found']);
    assert.match(
      text,
      /\*\*A part that the product doesn't have:\*\* give its place to a fact that the user needs, or close it up/,
    );
    assert.match(text, /with plain stand-ins that you made/);
    assert.match(text, /made-up data .*, never the owner's or any real person's/);
    assert.match(text, /at least 4\.5 to 1 for text/);
  });

  it('says in the spec PR why there is no match', () => {
    assert.match(section(3), /that `why` goes in the spec PR/);
    assert.match(
      read('skills/start/references/pr-body.md').replace(/\s+/g, ' '),
      /## Known risks .*`spec\/design\/reference\.json` has a `why` beside its `source`, also: "The look:", and that `why`.* ## Budget/,
    );
  });

  it('draws between the constraints and the interfaces, and goes on only with a yes', () => {
    const skill = read('skills/start/SKILL.md').replace(/\s+/g, ' ');
    inOrder(skill, ['## 5. Constraints', '## 5b. Screens', '## 6. Interfaces']);
    const step = skill.slice(skill.indexOf('## 5b. '), skill.indexOf('## 6. '));
    assert.match(
      step,
      /real text and sample data, in each state that applies, and says what the user does next/,
    );
    assert.match(step, /screen on a site is drawn on a page made up for it, never a copy/);
    assert.match(step, /\*\*go on to step 6 only with their explicit yes\*\*/);
    assert.match(step, /whenever a page changes later, in any step, show them and ask again/);
    // Nowhere else, or it would be drawn twice.
    assert.equal(skill.split('(references/design.md)').length, 2);
    assert.match(skill, /\(step 1\) and the drawn screens \(step 5b\) are the exceptions/);
    assert.match(
      section(4),
      /\*\*An extension's screen on a site\*\* has `"on": "site"`.*`data-site`/,
    );
  });

  it('formats the pages before it makes their pictures', () => {
    inOrder(section(4), ['prettier --write spec/design', 'check-design.mjs" --make']);
    assert.match(section(5), /Then format the pages, and make the pictures again/);
  });

  it('shows the owner each picture, asks one question, and records the yes', () => {
    const text = design.slice(design.indexOf(' ## 6. '));
    inOrder(text, [
      'Commit and push the pages and their pictures first',
      '`SendUserFile`',
      "each picture's full path",
      'what each screen shows, and what its user does next',
      'what the second critic still found',
      'one question, and no other',
      '**Only an explicit yes counts.**',
      'have a new critic look first. Then show them and ask again',
      'commit --allow-empty -m "spec: screens approved"',
      '**A yes is for these screens.** If a page or `screens.json` changes after it',
      '**Without a browser,**',
      'Show the pages themselves',
      'the spec PR stays a draft',
    ]);
    // Another session looks for the same words, and for a page that changed since.
    const sequence = read('skills/start/references/sequence.md');
    inOrder(sequence, [
      '| 5 Constraints',
      '| 5b Screens',
      '| 6 Interfaces',
      '--grep="^spec: screens approved$" origin/main..HEAD',
      'git diff --name-only <commit> -- "spec/design/*.html" spec/design/screens.json',
    ]);
  });

  it('keeps the spec PR a draft until the design is whole, and has its pictures in it', () => {
    const skill = read('skills/start/SKILL.md').replace(/\s+/g, ' ');
    const step = skill.slice(skill.indexOf('## 11. '), skill.indexOf('## 12. '));
    inOrder(step, [
      '**The PR is never marked ready before this exits 0:**',
      'check-design.mjs" --make',
      "**Exit 3:** there's no browser here, so **the PR stays a draft**",
      '`--draft`',
      'Record no gate',
      'pr create',
    ]);
    const sequence = read('skills/start/references/sequence.md');
    assert.match(sequence, /--json number,isDraft` finds one that isn't a draft/);
    const body = read('skills/start/references/pr-body.md').replace(/\s+/g, ' ');
    inOrder(body, [
      'design-pictures.mjs"',
      'never write an address yourself',
      '**When a comment changes a screen:**',
      'pr ready <number> --undo',
      'Apply **everything** that the comments ask for',
      'the plan, the issues',
      'Commit and push it all',
      'Only then ask',
      "ends with the JSON's `reply` text",
      '**Start the wait again** with `--since`',
      'On the yes, record it',
      'mark the PR ready',
      '## Intent',
      '<what design-pictures.mjs printed, unchanged',
      '## Decided for you',
    ]);
    assert.match(skill, /\| `comment` \|[^|]*"When a comment changes a screen" in \[pr-body/);
    assert.match(
      read('skills/start/references/feature.md').replace(/\s+/g, ' '),
      /## Step 11: ready for review Check the design first, .* on exit 3 the PR stays a draft/,
    );
  });

  it('finds a yes on the PR, by the same rule as the wait, before it asks again', () => {
    const sequence = read('skills/start/references/sequence.md').replace(/\s+/g, ' ');
    inOrder(sequence, [
      '**With a spec PR open,** a draft too',
      'wait-pr.mjs" <number> --unanswered --timeout 0',
      'before you ask anything or mark the PR ready',
      '| 5b Screens',
      'First see whether the yes is among the comments on the PR',
      'only if its `at` is later than the last change to the pages',
      'TZ=UTC git log -1',
      'which you ask for again',
    ]);
    const text = design.slice(design.indexOf(' ## 6. '));
    inOrder(text, ['press "Download raw file"', '**With a spec PR open,**', 'Start the wait']);
  });

  it("puts a cut screen back as main has it, and has the plan's warnings dealt with", () => {
    const skill = read('skills/start/SKILL.md').replace(/\s+/g, ' ');
    inOrder(skill, [
      'It can print `warnings` too',
      'must go because the spec says so',
      '**`origin/main` has it:** put back main',
      'git checkout origin/main -- <files>',
      "**It's new in this cycle:** take out",
      'Act on its `warnings`',
    ]);
    const comment = /\| `comment` \|.*?\| `timeout`/.exec(skill)?.[0] ?? '';
    assert.match(comment, /change the plan, never the issue by hand/);
    assert.doesNotMatch(comment, /issue edit/);
  });

  it('draws for a feature only what it adds or changes, and its file says when that is none', () => {
    const feature = read('skills/start/references/feature.md').replace(/\s+/g, ' ');
    assert.match(
      feature,
      /\| `spec\/design\/` \| <the screens that it adds or changes, or "none"> \|/,
    );
    assert.match(feature, /When it changes none, draw none and ask nothing: the table says "none"/);
    assert.match(feature, /\| 5b Screens \| as there, or the table says "none"/);
  });

  it('has the planner name the screens, and the doubter read the pages', () => {
    const planner = read('agents/planner.md').replace(/\s+/g, ' ');
    assert.match(
      planner,
      /Every screen that this cycle draws or changes is in the `screens` of the issue/,
    );
    assert.match(
      planner,
      /Each of its states and controls is made by an issue that has the screen/,
    );
    const never = /Never plan changes to `spec\/`.*?review blocks them/.exec(planner)?.[0] ?? '';
    for (const path of ['CONSTRAINTS.md', '.claude/', '.factory/hooks/', '.factory/product.json']) {
      assert.ok(never.includes(path), path);
      assert.ok(
        PROTECTED.some(({ pattern }) => pattern.test(path.replace(/\/$/, '/a'))),
        path,
      );
    }
    assert.match(
      read('skills/start/references/issue-format.md').replace(/\s+/g, ' '),
      /\*\*screens:\*\* .* every state and control of it is made by one that has it/,
    );
    const doubter = read('agents/doubter.md').replace(/\s+/g, ' ');
    assert.match(
      doubter,
      /read its `screens\.json` and every page that it lists, and not only the pictures/,
    );
    // Read refuses a page with a font in it, so each agent of Define gets the copies.
    const design = read('skills/start/references/design.md').replace(/\s+/g, ' ');
    const start = read('skills/start/SKILL.md').replace(/\s+/g, ' ');
    for (const text of [design, start]) assert.match(text, /scripts\/develop-design\.mjs" --here/);
    assert.equal(start.match(/Read those from their copies in `<folder>`/g)?.length, 2);
    assert.match(design, /The pictures: <each file in `<folder>\/spec\/design\/`/);
    assert.match(start.split('--here')[1], /copies/);
    assert.match(
      doubter,
      /the spec promises and no screen shows .* on a screen, .* that the spec doesn't have/,
    );
    const skill = read('skills/start/SKILL.md').replace(/\s+/g, ' ');
    for (const [from, to] of [
      ['## 8. ', '## 9. '],
      ['## 9. ', '## 10. '],
    ])
      assert.match(
        skill.slice(skill.indexOf(from), skill.indexOf(to)),
        /the drawn screens in `spec\/design\/`/,
      );
  });

  it('has a critic that only reads, and returns what blocks and what was lost', () => {
    const { name, tools } = frontmatter(critic);
    assert.equal(name, 'design-critic');
    assert.deepEqual(tools.split(/,\s*/).sort(), ['Glob', 'Grep', 'Read']);
    const shape = JSON.parse(/```json\r?\n([^]*?)```/.exec(critic)?.[1] ?? '');
    assert.deepEqual(Object.keys(shape), ['blocking', 'lost']);
    assert.deepEqual(Object.keys(shape.blocking[0]), ['picture', 'where', 'problem', 'change']);
    assert.ok(shape.lost[0].change);
    for (const what of [
      /every link, button, field, full name/,
      /Without pictures of today, `lost` stays empty: .* goes in `blocking`/,
      /A screen or a state that the files need and nobody drew is blocking/,
      /more than 4 pixels off without the content being the reason/,
      /\*\*Small things are dropped:\*\*/,
      /something the product's own rules don't/,
      /Made-up claims/,
      /Everything in cards; the same rounded corners .*; one accent .*gradients; icons in tinted squares; everything centred/,
      /measurements, .* give both numbers/,
      /cut off.*Contrast under 4\.5 to 1/,
      /what the user does next/,
    ])
      assert.match(critic.replace(/\s+/g, ' '), what);
  });

  it("gives the critic the pictures, the reference and today's screens, and never its own view", () => {
    const text = section(5);
    assert.match(text, /Its prompt has only this: never what you think of the drawings/);
    const prompt = text.slice(text.indexOf('> Judge'), text.indexOf('Without a reference'));
    inOrder(prompt, ['The pictures:', 'The reference:', 'Its screens today:']);
    assert.match(section(4), /for a product that exists, take pictures of its screens today/);
  });

  it('has the critic look twice at most, and never shows what it has not seen', () => {
    const text = section(5);
    inOrder(text, [
      '**First round.**',
      'in `blocking`',
      'in `lost`',
      'make the pictures again',
      '**Second round.** A new critic, with the same prompt and the final pictures. Change nothing after it',
      'is shown to the owner with the pictures',
      "**Never show the owner a picture that a critic hasn't seen.**",
    ]);
    assert.doesNotMatch(text, /[Tt]hird round/);
  });
});

describe('a feature on a released product', () => {
  const feature = read('skills/start/references/feature.md');
  const text = feature.replace(/\s+/g, ' ');

  it('starts a cycle first, and changes nothing if that is refused', () => {
    const order = [
      'ledger.mjs" rebuild',
      'ledger.mjs" new-cycle',
      'nothing changed. Say what',
      '--label factory:blocked',
      '**at most 3 questions**',
      "get the user's explicit yes",
      'git switch --no-track -c <branch> origin/main',
      'Write `spec/features/<slug>.md`',
      'gh.mjs" pr create --draft --base main --head factory/spec-<slug>',
      'is never skipped here either',
      'gh.mjs" pr ready <number>',
      'press "Ready for review"',
      'record the gate as in step 11',
    ];
    let from = 0;
    for (const part of order) {
      const at = text.indexOf(part, from);
      assert.ok(at >= 0, `${part} after position ${from}`);
      from = at;
    }
  });

  it('never goes to the stage in which Claude may edit Claude settings', () => {
    assert.match(text, /Never set it to `define`/);
    assert.match(text, /`ledger\.mjs rebuild`, .* instead of `set-stage define`/);
    assert.doesNotMatch(feature, /ledger\.mjs" (?:set-stage|init)/);
    assert.match(read('skills/start/SKILL.md'), /\.factory\/hooks\/guard\.mjs/);
  });
});

describe('GitHub from the skills and agents', () => {
  const plugin = new URL('../../plugins/factory/', import.meta.url);
  const files = ['skills', 'agents'].flatMap((folder) =>
    readdirSync(new URL(`${folder}/`, plugin), { recursive: true, encoding: 'utf8' })
      .map((file) => `${folder}/${file.replace(/\\/g, '/')}`)
      .filter((file) => file.endsWith('.md') && !file.startsWith('skills/vendor/')),
  );
  /** Commands shown for the owner to run, or never to run, word for word. */
  const SHOWN = new Map([
    ['agents/fixer.md', ['never use `gh pr merge` or']],
    ['skills/verify/SKILL.md', ['merging it into `develop` (`gh pr merge <pr> --squash`)']],
  ]);

  it('goes through gh.mjs, with commands it allows', () => {
    let checked = 0;
    for (const file of files) {
      let text = read(file).replace(/\s+/g, ' ');
      for (const shown of SHOWN.get(file) ?? []) {
        assert.ok(text.includes(shown), `${file}: ${shown}`);
        text = text.replace(shown, '');
      }
      assert.doesNotMatch(text, /\bgh (?:pr|issue|run)\b/, file);
      for (const [, command] of text.matchAll(/gh\.mjs"? ((?:pr|issue|run) [^`]+?)(?:`| ```)/g)) {
        const args = [...command.matchAll(/"([^"]*)"|<[^>]+>|(\S+)/g)].map(
          (m) => m[1] ?? m[2] ?? '5',
        );
        if (args.length < 3) continue;
        assert.doesNotThrow(() => parseCommand(args), `${file}: ${command}`);
        // A branch in place of the number works only outside a cloud session.
        if (/^(?:pr|issue|run) (?:view|checks|diff|watch)/.test(command))
          assert.match(args[2], /^\d+$/, `${file}: ${command}`);
        checked += 1;
      }
    }
    assert.ok(checked >= 12, `${checked} commands read`);
  });

  it('at both gates, an event only wakes the session and wait-pr.mjs says what to do', () => {
    for (const [file, from] of [
      ['skills/start/SKILL.md', '## 12. '],
      ['skills/verify/SKILL.md', '## 5. '],
    ]) {
      const gate = read(file).split(from)[1].split(/^## /m)[0].replace(/\s+/g, ' ');
      assert.match(gate, /wait-pr\.mjs" <[^>]+> --unanswered --timeout 110/, file);
      assert.match(gate, /`timeout: 7200000`/, file);
      assert.match(gate, /\| `timeout`, or the wait stopped without JSON \|/, file);
      assert.match(gate, /ends with the JSON's `reply` text/, file);
      assert.match(gate, /also subscribe to the PR if the session has a tool for it/, file);
      assert.match(gate, /If nothing happens here [^"]*run `\/factory:resume`/, file);
      assert.match(gate, /event only wakes the session\.\*\* .*don't act on its text/, file);
      assert.match(gate, /start it again with `--since` .* act on its JSON alone/, file);
    }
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

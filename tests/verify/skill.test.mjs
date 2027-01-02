// @ts-check
// T45: the verify skill and its references say the same things as the scripts they run.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { taskDrops, taskKey } from '../../plugins/factory/scripts/lib/task-issue.mjs';

const PLUGIN = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
const read = (/** @type {string} */ path) =>
  readFileSync(`${PLUGIN}${path}`, 'utf8').replace(/\r\n/g, '\n');
const SKILL = read('skills/verify/SKILL.md');
const FRONT = /^---\n([\s\S]*?)\n---\n/.exec(SKILL)?.[1] ?? '';
const TOOLS = (/^allowed-tools: (.*)$/m.exec(FRONT)?.[1] ?? '').split(/,\s*/);

describe('the verify skill', () => {
  it('is named verify and says it never asks anything', () => {
    assert.match(FRONT, /^name: verify$/m);
    assert.match(FRONT, /Never asks anything/);
    assert.match(SKILL, /never asks the user a question/);
  });

  it('cannot merge, run a workflow on GitHub, or push', () => {
    for (const tool of TOOLS) {
      assert.doesNotMatch(
        tool,
        /gh pr merge|gh workflow|gh run rerun|git push|Bash\(gh:|Bash\(\*/,
        tool,
      );
    }
    assert.ok(TOOLS.includes('Workflow'));
    assert.ok(TOOLS.includes('Bash(node:*)'));
  });

  it('runs every script it names, and each exists', () => {
    const scripts = [...SKILL.matchAll(/scripts\/([\w-]+\.mjs)/g)].map((m) => m[1]);
    for (const script of [
      'verify-plan.mjs',
      'ledger.mjs',
      'fix-loop.mjs',
      'merge-bump.mjs',
      'dossier.mjs',
      'wait-pr.mjs',
      'release-watch.mjs',
    ]) {
      assert.ok(scripts.includes(script), `the skill runs ${script}`);
    }
    for (const script of new Set(scripts)) {
      assert.ok(existsSync(`${PLUGIN}scripts/${script}`), `scripts/${script} exists`);
    }
  });

  it('merges the version bump itself, before opening the release PR (T36)', () => {
    const merge = SKILL.indexOf('scripts/merge-bump.mjs');
    const dossier = SKILL.indexOf('scripts/dossier.mjs');
    assert.ok(merge > 0 && dossier > merge, 'merge-bump runs before the dossier');
    assert.match(SKILL, /Don't merge it any other\s+way\./);
  });

  it('handles every next step verify-plan and fix-loop can print', () => {
    for (const next of ['verify', 'build', 'gate2', 'watch', 'nothing', 'blocked']) {
      assert.match(SKILL, new RegExp(`\\| \`${next}\` +\\|`), `verify-plan next: ${next}`);
    }
    for (const next of ['release', 'fix', 'blocked']) {
      assert.match(SKILL, new RegExp(`\\| \`${next}\` +\\|`), `fix-loop next: ${next}`);
    }
    for (const outcome of ['released', 'timeout']) {
      assert.match(SKILL, new RegExp(`\\| \`${outcome}\``), `release-watch outcome: ${outcome}`);
    }
    assert.match(SKILL, /`rolled-back`, `failed`/);
    for (const event of ['merged', 'closed', 'comment', 'error']) {
      assert.match(SKILL, new RegExp(`\\| \`${event}\` +\\|`), `wait-pr event: ${event}`);
    }
  });

  it('launches the factory:verify workflow and runs the long waits in the background', () => {
    assert.match(SKILL, /`name: "factory:verify-workflow"`/);
    assert.match(SKILL, /Run this \*\*in the background\*\*/);
    assert.equal((SKILL.match(/as a \*\*background\*\* shell command/g) ?? []).length, 2);
    assert.match(SKILL, /never run or re-run `release\.yml`/);
  });

  it('says what step 1 waits for, within its time limit, and what counts as a loop', () => {
    assert.match(SKILL, /then checks Sentry/);
    const limit = Number(/`timeout: (\d+)`/.exec(SKILL)?.[1]);
    assert.ok(limit > (30 + 15 + 15) * 60_000, 'longer than ci, staging and Sentry together');
    assert.equal(limit, 120 * 60_000, "longer than a mobile product's 110 minutes");
    assert.match(read('scripts/verify-plan.mjs'), /'preview-timeout'\], 6600\)/);
    assert.match(
      read('skills/verify/references/fix-loop.md'),
      /since Gate 1 or the previous release, whichever is later/,
    );
  });

  it('says what differs for an extension, in its own words', () => {
    const part = SKILL.split('## A browser extension')[1]?.split('\n## ')[0] ?? '';
    const checks = read('skills/verify/references/checks.md').split('## A browser extension')[1];
    const about = checks?.split('\n## ')[0] ?? '';
    for (const text of [part, about]) {
      assert.ok(text.length > 500);
      assert.doesNotMatch(text, /staging|production|testers|\bstores?\b|sentry|railway/i);
    }
    assert.match(SKILL, /see "A browser extension" below before you begin/);
    assert.match(part, /publishes the extension as a zip on GitHub/);
    assert.match(part, /nothing was published, and nobody's version changed/);
    assert.match(about, /preview: \{path, dist\}/);
    for (const id of ['e2e', 'browser-sweep', 'observability', 'security-performance'])
      assert.match(about, new RegExp(`\\| \`${id}\``), id);
  });

  it('says how drawn screens are compared, and what is no finding', () => {
    const tester = read('agents/tester.md');
    const part = tester.split('## Comparing screens with their pictures')[1]?.split('\n## ')[0];
    const text = (part ?? '').replace(/\s+/g, ' ');
    assert.match(text, /^ Only when the prompt lists drawn screens\./);
    // The heading that the prompt sends it to.
    assert.match(read('workflows/verify.js'), /"Comparing screens with their pictures"/);
    assert.match(tester, /^tools: Read, .*Bash/m);
    assert.match(text, /open its picture with the Read tool/);
    for (const state of ['first-use', 'in-use', 'nothing-found', 'failed'])
      assert.match(text, new RegExp(`- \`${state}\`: `), state);
    assert.match(text, /a new account, or a new browser context with nothing stored/);
    assert.match(text, /block the request .* in your browser only/);
    assert.match(text, /Never change the product's code or the data that staging has to get there/);
    assert.match(text, /returned with `compared: false` and why, and is no finding/);
    assert.deepEqual(
      [...(part ?? '').matchAll(/^\d\. \*\*(.*?)\*\*/gm)].map((m) => m[1]),
      [
        'Something is missing.',
        'Another order.',
        'Text that is cut off or overlaps,',
        'No styles.',
      ],
    );
    assert.match(text, /The `note` is empty for a state that you compared/);
    assert.match(text, /The data in a picture is made up\.\*\* What differs because the real data/);
    assert.match(text, /A fact that no row has is missing; one that a row lacks/);
    assert.match(text, /nobody changes `spec\/design\/` to make a comparison pass/);
    // An app: what its preview run kept, under the names that mobile-preview.yml gives them.
    assert.match(text, /scripts\/app-pictures\.mjs" --repo <repo> --run <number> --platform/);
    const preview = read('templates/mobile/.github/workflows/mobile-preview.yml');
    for (const name of ['preview-android', 'preview-ios'])
      assert.match(preview, new RegExp(`name: ${name}\\n +path: apps/mobile/preview`));
    assert.match(
      text,
      /lists `problems`, .* or a picture can't be opened, add a warning that says/,
    );
  });

  it('says how controls are tried, what each reason means, and what is never done to try one', () => {
    const tester = read('agents/tester.md');
    const part = tester.split('## Trying every control')[1]?.split('\n## ')[0] ?? '';
    const text = part.replace(/\s+/g, ' ');
    const workflow = read('workflows/verify.js');
    assert.match(workflow, /"Trying every control" in your instructions/);
    assert.match(text, /^ Only when the prompt lists controls\./);
    const reasons = [...part.matchAll(/^ {2}- `([\w-]+)`: /gm)].map((m) => m[1]);
    assert.deepEqual(reasons, ['payment', 'account', 'device', 'third-party']);
    assert.match(workflow, new RegExp(`REASONS = \\['${reasons.join("', '")}'\\]`));
    assert.match(text, /not "couldn't find it", "no time"/);
    assert.match(text, /A control that you couldn't find has failed/);
    assert.match(text, /Never pay with real money, never send anything to a real person/);
    assert.match(text, /delete only what you made yourself/);
    assert.match(
      text,
      /stop its request in your own browser with `page\.route`.*answer it there as the server would/,
    );
    assert.match(text, /the `note` says that the server's answer was made up/);
    assert.match(text, /Never write the address or the password of an account that you made/);
    assert.match(text, /Make one finding for each cause/);
    assert.match(text, /only when a flow of the preview run used it/);
    assert.match(text, /git show <sha>:apps\/mobile\/\.maestro\/<flow>\.yaml/);
  });

  it('marks an issue that drops a control so that verify-plan.mjs can read it', () => {
    const marker = /<!-- factory:task v1 key=<key> drops=.*-->/.exec(SKILL)?.[0] ?? '';
    const url = 'https://github.com/o/r/pull/41#issuecomment-9';
    const body = marker
      .replaceAll('<screen>.<control>', 'list.sold')
      .replace('<key>', 'no-sold')
      .replace('<url>', url);
    assert.deepEqual(taskDrops(body), { controls: ['list.sold'], comment: url });
    assert.equal(taskKey(body), 'no-sold');
    assert.equal(taskDrops('<!-- factory:task v1 key=no-sold -->\n drops=list.sold'), null);
    const spaced = body.replace('list.sold,', 'list.sold, ');
    assert.equal(taskKey(spaced), 'no-sold');
  });

  it('makes each way out of a control that still fails work', () => {
    const part =
      SKILL.split('### What the user said of a drawn control')[1]?.split('\n## ')[0] ?? '';
    assert.match(SKILL, /\| `verify` .*"What the user said of a drawn control"/);
    assert.match(part, /wait-pr\.mjs" <releasePr> --unanswered --poll --timeout 0/);
    assert.match(part, /`ledger unblock` before `set-stage`/);
    assert.match(part, /The user merges that one/);
    const batch = /const BATCH = (\d+);/.exec(read('workflows/verify.js'))?.[1];
    assert.match(
      read('skills/verify/references/checks.md'),
      new RegExp(`tries at most ${batch} controls`),
    );
  });

  it('links its three references, which exist', () => {
    for (const ref of ['checks.md', 'fix-loop.md', 'dossier.md']) {
      assert.match(SKILL, new RegExp(`\\(references/${ref.replace('.', '\\.')}\\)`));
      assert.ok(existsSync(`${PLUGIN}skills/verify/references/${ref}`), ref);
    }
  });

  it('checks.md lists the checks verify.js runs, with their agents and models', () => {
    const checks = read('skills/verify/references/checks.md');
    const workflow = read('workflows/verify.js');
    for (const id of [
      'e2e',
      'browser-sweep',
      'observability',
      'migrations',
      'security-performance',
      'docs',
    ]) {
      assert.match(workflow, new RegExp(`id: '${id}'`), `verify.js runs ${id}`);
      assert.match(checks, new RegExp(`\\| \`${id}\``), `checks.md lists ${id}`);
    }
    assert.match(workflow, /id: 'screen-sweep'/);
    assert.match(checks, /\| `screen-sweep`/);
    assert.match(checks, /`factory:tester` \(Haiku\)/);
    assert.match(checks, /`factory:release-lead` \(Opus\)/);
  });

  it('Build hands off to it, and Verify hands back to Build for fixes', () => {
    const build = read('skills/build/SKILL.md');
    assert.match(build, /invoke `factory:verify` with the Skill tool/);
    assert.doesNotMatch(build, /arrives with task T45/);
    assert.match(SKILL, /`ledger set-stage build`, then invoke `factory:build`/);
  });
});

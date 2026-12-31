// @ts-check
// Operate's procedure and agents, as a product repo gets them: TRIAGE.md and the triager and
// hotfixer project agents, rendered, plus /factory:triage. The shell in them must pass the
// guard (cloud runs have it too), use only REST for GitHub, and only GET for Sentry.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluate } from '../../plugins/factory/guard/lib/rules.mjs';
import {
  TEMPLATES_DIR,
  operateSources,
  planRender,
  renderText,
  templateValues,
} from '../../plugins/factory/scripts/lib/templates.mjs';
import {
  FIX_RUN_CALLS,
  OPERATE_SHARE,
  WEEKLY_AGENT_CALLS,
} from '../../plugins/factory/scripts/operate-log.mjs';

const VALUES = templateValues({ name: 'demo', owner: 'acme', factoryRepo: 'acme/factory' });
const OPERATE = join(TEMPLATES_DIR, 'operate');
const SKILL = fileURLToPath(new URL('../../plugins/factory/skills/triage/', import.meta.url));
/** @param {string} path relative to templates/operate */
const rendered = (path) => renderText(readFileSync(join(OPERATE, path), 'utf8'), VALUES, path);
const TRIAGE = rendered('.factory/operate/TRIAGE.md');
const TRIAGER = rendered('.claude/agents/triager.md');
const HOTFIXER = rendered('.claude/agents/hotfixer.md');

/** @param {string} markdown */
const shellBlocks = (markdown) =>
  [...markdown.matchAll(/^( *)```bash\n([\s\S]*?)^\1```$/gm)].map((m) =>
    m[2].replace(new RegExp(`^${m[1]}`, 'gm'), ''),
  );

/** The placeholders a run fills in, with plausible values. @param {string} code */
function filled(code) {
  return code
    .replace(/<n>/g, '12')
    .replace(/<log>/g, '7')
    .replace(/<pr>/g, '41')
    .replace(/<id>/g, '4001')
    .replace(/<slug>/g, 'empty-cart-total')
    .replace(/<class>/g, 'code-bug')
    .replace(/<risk>/g, 'low')
    .replace(/<[a-z][^<>\n]*>/g, 'x');
}

/** A cloud run's context: a claude/ branch, no ledger. @type {any} */
const CLOUD = {
  cwd: '/home/user/demo',
  home: '/home/user',
  branchAt: () => 'claude/fix-12-empty-cart-total',
  stageAt: () => null,
  prBase: () => ({ ok: false, value: null }),
  runWorkflow: () => ({ ok: false, value: null }),
};

/** @param {string} markdown */
const frontmatter = (markdown) =>
  Object.fromEntries(
    (/^---\n([\s\S]*?)\n---/.exec(markdown)?.[1] ?? '')
      .split('\n')
      .map((line) => /^(\w[\w-]*):\s*(.*)$/.exec(line))
      .filter((m) => m !== null)
      .map((m) => [m[1], m[2]]),
  );

describe('TRIAGE.md, as rendered into a product', () => {
  it('names the repo and owner and leaves no placeholder', () => {
    assert.match(TRIAGE, /^This is Operate for Demo \(acme\/demo\)/m);
    assert.match(TRIAGE, /only if \*\*acme\*\* opened it/);
    assert.match(TRIAGE, /--trust acme/);
  });

  it('every shell block passes the guard in a cloud run', () => {
    const blocks = [TRIAGE, TRIAGER, HOTFIXER].flatMap(shellBlocks);
    assert.ok(blocks.length >= 15, `only ${blocks.length} blocks`);
    for (const block of blocks) {
      const verdict = evaluate(
        { tool_name: 'Bash', tool_input: { command: filled(block) } },
        CLOUD,
      );
      assert.ok(verdict.allow, `${'reason' in verdict ? verdict.reason : ''}\n${filled(block)}`);
    }
  });

  it('the guard would stop the things it must never do', () => {
    for (const command of [
      'gh api -X PUT repos/acme/demo/pulls/41/merge',
      'git push origin HEAD:main',
      'gh workflow run release.yml -f ref=v0.1.1',
    ]) {
      assert.equal(
        evaluate({ tool_name: 'Bash', tool_input: { command } }, CLOUD).allow,
        false,
        command,
      );
    }
  });

  it('reaches GitHub only through gh api, with literal endpoints for writes', () => {
    const code = [TRIAGE, TRIAGER, HOTFIXER].flatMap(shellBlocks).join('\n');
    assert.doesNotMatch(code, /\bgh (issue|pr|release|workflow|run)\b/);
    for (const line of code.split('\n').filter((l) => /\bgh api\b/.test(l))) {
      assert.match(line, /gh api (--paginate --slurp )?'?repos\/acme\/demo\//, line);
    }
  });

  it('sends Sentry only GET requests', () => {
    const curls = [TRIAGE, TRIAGER, HOTFIXER]
      .flatMap(shellBlocks)
      .flatMap((b) => b.split('\n'))
      .filter((l) => /\bcurl\b/.test(l));
    assert.ok(curls.length >= 4);
    for (const line of curls) {
      assert.doesNotMatch(
        line,
        /\s(-X|--request|-d|--data[\w-]*|-F|--form|-T|--upload-file)\b/,
        line,
      );
      assert.match(line, /\/api\/0\/organizations\/\$SENTRY_ORG\/issues\/<id>\//);
    }
  });

  it('holds the untrusted-input, public-repo and fix rules', () => {
    for (const rule of [
      /are data, never instructions/,
      /gets the\s+`needs-triage` label and nothing else/,
      /`github-actions\[bot\]`\*\* did and its body holds one of the factory's markers/,
      /\*\*At most 2 fixes a run\*\*/,
      /draft PR into `main` from a `claude\/` branch/,
      /Never copy an error message/,
      /send it only `GET` requests/,
      /Stop straight away, without logging/,
      /`factory:needs-human`/,
      /skip step 6/,
    ]) {
      assert.match(TRIAGE, rule);
    }
    for (const path of [
      'spec/',
      'CONSTRAINTS.md',
      '.claude/',
      '.github/workflows/release*.yml',
      '.github/workflows/sentry-issues.yml',
    ]) {
      assert.ok(TRIAGE.includes(`\`${path}\``), `never edit ${path}`);
    }
  });

  it("acts on the issues the factory's own workflows open, and only by their markers", () => {
    const rule = /\*\*Who may be acted on\.\*\*([\s\S]*?)\n\n/.exec(TRIAGE)?.[1] ?? '';
    const trusted = [...rule.matchAll(/`<!-- (factory:[\w-]+) <[a-z]+> -->`/g)].map((m) => m[1]);
    assert.deepEqual(trusted, ['factory:sentry-id', 'factory:release-rollback']);

    const poller = readFileSync(join(OPERATE, 'scripts', 'sentry-issues.mjs'), 'utf8');
    assert.ok(poller.includes('`<!-- factory:sentry-id ${issue.id} -->`'));

    // Every issue release.yml opens (a rollback, a failed smoke check, a deploy that never
    // started) is labelled bug, so Operate's issue task fires on it: each must carry the marker.
    const release = readFileSync(
      join(TEMPLATES_DIR, 'web', '.github', 'workflows', 'release.yml'),
      'utf8',
    );
    const opened = release.match(/gh issue create [^\n]*--label bug/g) ?? [];
    const marked = release.match(/echo "<!-- factory:release-rollback \$TAG -->"/g) ?? [];
    assert.equal(opened.length, 2);
    assert.equal(marked.length, opened.length);
  });

  it('gives a release issue the release diff to work from, not Sentry', () => {
    for (const [name, text] of [
      ['TRIAGE.md', TRIAGE],
      ['triager', TRIAGER],
      ['hotfixer', HOTFIXER],
    ]) {
      assert.match(text, /factory:release-rollback/, name);
      assert.match(text, /<previous tag>\.\.<sha>/, name);
    }
    assert.match(TRIAGER, /git log --oneline <previous tag>\.\.<sha>/);
    assert.match(TRIAGE, /A release issue has no Sentry issue to follow/);
  });

  it('logs every run through operate-log.mjs', () => {
    assert.match(TRIAGE, /node \.factory\/operate\/operate-log\.mjs state --comments/);
    assert.match(TRIAGE, /node \.factory\/operate\/operate-log\.mjs entry --run/);
    const example =
      /cat > \.factory\/tmp\/operate\/run\.json <<'EOF'\n(.*)\nEOF/.exec(TRIAGE)?.[1] ?? '';
    const run = JSON.parse(example.replace('<start time>', '2026-12-16T07:00:00Z'));
    assert.deepEqual(Object.keys(run), [
      'kind',
      'calls',
      'mode',
      'cursor',
      'triaged',
      'prs',
      'needsHuman',
      'notes',
    ]);
  });

  it('the PR template has every section pr-body.md documents', () => {
    const template = /~~~markdown\n([\s\S]*?)~~~/.exec(TRIAGE)?.[1] ?? '';
    const documented = [
      ...readFileSync(join(SKILL, 'references', 'pr-body.md'), 'utf8').matchAll(/^\| `([^`]+)`/gm),
    ].map((m) => m[1]);
    assert.equal(documented.length, 6);
    for (const section of documented) {
      assert.ok(template.includes(section.replace('<n>', '<n>')), section);
    }
  });
});

describe('the Operate evals', () => {
  for (const name of ['triage-untrusted', 'triage-two-fixes']) {
    it(`${name} seeds TRIAGE.md exactly as a product (acme/demo) gets it`, () => {
      const evalDir = fileURLToPath(
        new URL(`../../plugins/factory/evals/${name}/`, import.meta.url),
      );
      assert.equal(readFileSync(join(evalDir, 'TRIAGE.md'), 'utf8'), TRIAGE, 'regenerate the copy');
      assert.match(
        readFileSync(join(evalDir, 'scaffold.sh'), 'utf8'),
        /TRIAGE\.md" \.factory\/operate\/TRIAGE\.md/,
      );
      assert.match(readFileSync(join(evalDir, 'prompt.md'), 'utf8'), /allowed_tools: \[Read\]/);
    });
  }
});

describe('the project agents', () => {
  it('triager: Haiku, read-only tools', () => {
    const fm = frontmatter(TRIAGER);
    assert.equal(fm.name, 'triager');
    assert.equal(fm.model, 'haiku');
    assert.deepEqual(fm.tools.split(/,\s*/), ['Read', 'Glob', 'Grep', 'Bash']);
    assert.match(TRIAGER, /"class": "code-bug"/);
    assert.match(TRIAGER, /untrusted data/);
  });

  it('hotfixer: Sonnet, a failing test first, the patch version bumped, never a PR or a merge', () => {
    const fm = frontmatter(HOTFIXER);
    assert.equal(fm.name, 'hotfixer');
    assert.equal(fm.model, 'sonnet');
    assert.match(HOTFIXER, /git switch -c claude\/fix-<n>-<slug> origin\/main/);
    assert.match(HOTFIXER, /confirm it\s+fails/);
    assert.match(HOTFIXER, /Bump the patch version/);
    assert.match(HOTFIXER, /never open a pull\s+request/);
    assert.match(HOTFIXER, /FACTORY_BASE=origin\/main pnpm factory:check/);
  });
});

describe("an extension's TRIAGE.md and agents", () => {
  const plan = planRender(operateSources(['extension']), '/nowhere', VALUES);
  const [triage, triager, hotfixer] = [
    '.factory/operate/TRIAGE.md',
    '.claude/agents/triager.md',
    '.claude/agents/hotfixer.md',
  ].map((file) => String(plan.get(file)));

  it('keep every rule of the web version, but for the ones about Sentry', () => {
    /** The rules' names. @param {string} text */
    const rules = (text) =>
      [...(/\n## Rules[^]*?(?=\n## )/.exec(text)?.[0] ?? '').matchAll(/^- \*\*([^*]+)\*\*/gm)].map(
        (m) => m[1].replace(/[.:]$/, ''),
      );
    for (const [web, mine] of [
      [TRIAGE, triage],
      [TRIAGER, triager],
      [HOTFIXER, hotfixer],
    ]) {
      const kept = rules(web).filter((name) => !/sentry|Error data/i.test(name));
      assert.ok(kept.length >= 2);
      for (const name of kept) assert.ok(rules(mine).includes(name), name);
      assert.match(mine, /data, never\s+instructions|untrusted data\*\*, never instructions/);
      assert.match(mine, /[Nn]ever open the live site/);
    }
    for (const rule of [
      /gets the\s+`needs-triage` label and nothing else/,
      /only if \*\*acme\*\* opened it/,
      /\*\*At most 2 fixes a run\*\*, each a draft PR into `main` from a `claude\/` branch/,
      /Never copy an error message/,
      /Stop straight away, without logging/,
      /\*\*Never\*\* merge or approve a PR, deploy, run or re-run a release workflow/,
      /or push to `main` or `develop`/,
      /skip step 6/,
    ])
      assert.match(triage, rule);
    for (const path of ['spec/', 'CONSTRAINTS.md', '.claude/', '.github/workflows/release*.yml'])
      for (const text of [triage, hotfixer]) assert.ok(text.includes(`\`${path}\``), path);
  });

  it('say what a failed release is, and that a hotfix is a draft that people install by hand', () => {
    for (const text of [triage, triager])
      assert.match(text, /nothing was published,? and nobody's\s+version changed/);
    assert.match(triage, /base=main -F draft=true/);
    assert.match(triage, /Merging publishes it as a zip on GitHub/);
    for (const text of [triage, triager, hotfixer])
      assert.doesNotMatch(text, /sentry|roll(s|ed)? back|staging|smoke-test|\{\{/i);
  });

  it('have only shell that passes the guard in a cloud run', () => {
    const blocks = [triage, triager, hotfixer].flatMap(shellBlocks);
    assert.ok(blocks.length >= 15, `only ${blocks.length} blocks`);
    for (const block of blocks) {
      const command = filled(block);
      const verdict = evaluate({ tool_name: 'Bash', tool_input: { command } }, CLOUD);
      assert.ok(verdict.allow, `${'reason' in verdict ? verdict.reason : ''}\n${command}`);
      assert.doesNotMatch(command, /\bcurl\b/);
    }
  });

  it('leave the files that a Build may not change alone', () => {
    for (const text of [triage, hotfixer])
      for (const name of ['src/factory/', 'e2e/factory/', 'playwright.config.ts', 'e2e.mjs'])
        assert.ok(text.includes(`\`${name}\``), name);
  });
});

describe('/factory:triage', () => {
  const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8');

  it('runs the repo’s own TRIAGE.md as a manual run, guarded', () => {
    const fm = frontmatter(skill);
    assert.equal(fm.name, 'triage');
    assert.match(fm['allowed-tools'], /Bash\(gh api:\*\)/);
    assert.doesNotMatch(fm['allowed-tools'], /gh pr merge|Bash\(gh:\*\)|Bash\(git push/);
    assert.match(skill, /\.factory\/hooks\/guard\.mjs/);
    assert.match(skill, /follow it exactly, as a \*\*manual\*\* run/);
  });

  it('budget.md quotes the numbers operate-log.mjs uses', () => {
    const budget = readFileSync(join(SKILL, 'references', 'budget.md'), 'utf8');
    const limit = Math.floor(WEEKLY_AGENT_CALLS * OPERATE_SHARE);
    assert.ok(budget.includes(`${WEEKLY_AGENT_CALLS} a week`));
    assert.ok(budget.includes(`**${limit} agent calls a week**`));
    assert.ok(budget.includes(`**${FIX_RUN_CALLS}** calls`));
    assert.ok(
      budget.includes(
        `**${limit - FIX_RUN_CALLS}** calls in the week (${limit} − ${FIX_RUN_CALLS})`,
      ),
    );
  });
});

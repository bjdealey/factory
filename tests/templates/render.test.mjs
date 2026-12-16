// @ts-check
// T21–T22: rendering templates/common. The toolchain test (pnpm install + factory:check on the
// rendered repo) needs the network and pnpm, so it runs only with FACTORY_TEST_TOOLCHAIN=1, as
// the plugin-ci `templates` job does.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  TEMPLATES_DIR,
  TemplateError,
  planRender,
  renderTemplates,
  renderText,
  targetName,
  templateValues,
} from '../../plugins/factory/bin/lib/templates.mjs';

const VALUES = templateValues({
  name: 'screen-compiler',
  owner: 'someone',
  description: 'Compiles "custom" components into app screens',
  factoryRepo: 'someone/factory',
});
const COMMON = join(TEMPLATES_DIR, 'common');

describe('renderText', () => {
  it('fills placeholders and leaves GitHub expressions alone', () => {
    const out = renderText('name: {{name}} ref: ${{ github.ref }} {{ title }}', VALUES);
    assert.equal(out, 'name: screen-compiler ref: ${{ github.ref }} Screen Compiler');
  });

  it('names every placeholder without a value', () => {
    assert.throws(
      () => renderText('{{nope}} and {{alsoNope}}', VALUES, 'x.md'),
      (err) => {
        assert.ok(err instanceof TemplateError);
        assert.match(err.message, /x\.md: no value for \{\{nope\}\}, \{\{alsoNope\}\}/);
        return true;
      },
    );
  });

  it('fails if a stray {{ is left', () => {
    assert.throws(() => renderText('broken {{ here', VALUES), /left after rendering/);
  });
});

describe('templateValues', () => {
  it('derives the title and repo, and keeps values safe for JSON and YAML', () => {
    assert.equal(VALUES.title, 'Screen Compiler');
    assert.equal(VALUES.repo, 'someone/screen-compiler');
    assert.doesNotMatch(VALUES.description, /["'`\\]/);
  });

  it('rejects names that are not repo-safe', () => {
    for (const name of ['Screen', 'a b', '-x', 'x/y', '']) {
      assert.throws(
        () => templateValues({ name, owner: 'o', factoryRepo: 'o/f' }),
        TemplateError,
        name,
      );
    }
  });
});

describe('templates/common', () => {
  const plan = planRender([COMMON], join(tmpdir(), 'factory-nonexistent-dir'), VALUES);
  /** @param {string} file */
  const text = (file) => {
    const contents = plan.get(file);
    assert.ok(contents !== undefined, `${file} is rendered`);
    return String(contents);
  };

  it('renames _gitignore and *.tmpl', () => {
    assert.equal(targetName('_gitignore'), '.gitignore');
    assert.equal(targetName('CLAUDE.md.tmpl'), 'CLAUDE.md');
    assert.ok(plan.has('.gitignore') && plan.has('CLAUDE.md'));
    assert.ok(![...plan.keys()].some((f) => f.endsWith('.tmpl') || f.endsWith('_gitignore')));
  });

  it('leaves no placeholder unfilled', () => {
    for (const [file, contents] of plan) {
      assert.doesNotMatch(String(contents), /(?<!\$)\{\{/, file);
    }
  });

  it('keeps CLAUDE.md to 60 lines or fewer', () => {
    const lines = text('CLAUDE.md').trimEnd().split('\n').length;
    assert.ok(lines <= 60, `${lines} lines`);
    assert.match(text('CLAUDE.md'), /^# Screen Compiler/);
  });

  it('commits the hooks and Operate files, and nothing else under .factory', () => {
    const ignore = text('.gitignore').split('\n');
    for (const line of [
      '.factory/*',
      '!.factory/hooks/',
      '!.factory/operate/',
      '.env*',
      '!.env.example',
    ]) {
      assert.ok(ignore.includes(line), line);
    }
  });

  it('has every label from conventions.md', () => {
    const names = JSON.parse(text('labels.json')).map(
      (/** @type {{ name: string }} */ l) => l.name,
    );
    const expected = [
      'factory:spec',
      'factory:release',
      'factory:task',
      'factory:planned',
      'factory:ready',
      'factory:in-progress',
      'factory:blocked',
      'factory:found-in-verify',
      'factory:hotfix',
      'factory:triaged',
      'factory:needs-human',
      'factory:operate-log',
      'needs-triage',
      'sentry',
      'bug',
      'code-bug',
      'config-or-env',
      'external',
      'noise',
      'risk:low',
      'risk:medium',
      'risk:high',
    ];
    for (const name of expected) assert.ok(names.includes(name), name);
    assert.equal(new Set(names).size, names.length, 'no duplicates');
  });

  it('names the CI job ci, the required status check', () => {
    assert.match(text('.github/workflows/ci.yml'), /\njobs:\n(?:\s*#.*\n)*\s+ci:\n/);
    assert.match(text('.github/workflows/sync-develop.yml'), /git merge --no-edit origin\/main/);
  });

  it('fills the factory repo into the settings, and the check script into package.json', () => {
    const settings = JSON.parse(text('.claude/settings.json'));
    assert.equal(settings.extraKnownMarketplaces.factory.source.repo, 'someone/factory');
    const pkg = JSON.parse(text('package.json'));
    assert.equal(pkg.name, 'screen-compiler');
    assert.equal(pkg.scripts['factory:check'], 'node scripts/factory-check.mjs');
    assert.match(pkg.packageManager, /^pnpm@\d+\.\d+\.\d+$/);
  });

  it('refuses to overwrite existing files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-render-'));
    try {
      writeFileSync(join(dir, 'package.json'), '{}');
      assert.throws(() => renderTemplates([COMMON], dir, VALUES), /already exist.*package\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('rendered toolchain', { skip: process.env.FACTORY_TEST_TOOLCHAIN !== '1' }, () => {
  it('installs and passes pnpm factory:check, and fails it on a type error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-toolchain-'));
    /** @param {string} command */
    const run = (command) =>
      spawnSync(command, { cwd: dir, shell: true, encoding: 'utf8', timeout: 300_000 });
    try {
      renderTemplates([COMMON], dir, VALUES);
      for (const command of ['git init -q -b main', 'pnpm install --no-frozen-lockfile']) {
        const r = run(command);
        assert.equal(r.status, 0, `${command}\n${r.stdout}\n${r.stderr}`);
      }
      const pass = run('pnpm -s factory:check');
      assert.equal(pass.status, 0, `${pass.stdout}\n${pass.stderr}`);
      assert.match(pass.stdout, /all passed/);

      mkdirSync(join(dir, 'packages', 'shared', 'src'), { recursive: true });
      writeFileSync(
        join(dir, 'packages', 'shared', 'src', 'broken.ts'),
        'export const n: number = "x";\n',
      );
      const fail = run('pnpm -s factory:check');
      assert.notEqual(fail.status, 0);
      assert.match(`${fail.stdout}${fail.stderr}`, /typecheck failed/);
      assert.ok(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8').length > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// @ts-check
// T21–T22, T27: rendering templates/common and templates/web. The toolchain tests (pnpm install
// + factory:check on the rendered repo, and for web a build, a running server and the smoke
// script) need the network and pnpm, so they run only with FACTORY_TEST_TOOLCHAIN=1, as the
// plugin-ci `templates` job does.
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import {
  TEMPLATES_DIR,
  TemplateError,
  planRender,
  renderTemplates,
  renderText,
  targetName,
  templateValues,
} from '../../plugins/factory/scripts/lib/templates.mjs';

const VALUES = templateValues({
  name: 'screen-compiler',
  owner: 'someone',
  description: 'Compiles "custom" components into app screens',
  factoryRepo: 'someone/factory',
});
const COMMON = join(TEMPLATES_DIR, 'common');
const WEB = join(TEMPLATES_DIR, 'web');
const OPERATE = join(TEMPLATES_DIR, 'operate');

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

describe("a web product, against 0.11.3's", () => {
  // The digests are of what 0.11.3 rendered with these values. Only the files that the spec's success
  // criterion 7 names may differ, so that a mobile change can't reach a web product unseen.
  it('renders the same files, byte for byte', () => {
    const values = templateValues({ name: 'demo-app', owner: 'acme', factoryRepo: 'acme/factory' });
    const plan = planRender(
      [COMMON, WEB, OPERATE],
      join(tmpdir(), 'factory-nonexistent-dir'),
      values,
    );
    const before = JSON.parse(
      readFileSync(new URL('../fixtures/web-render-0.11.3.json', import.meta.url), 'utf8'),
    );
    // The lines that criterion 7 lets each of these files gain. Without them, it's the old file.
    /** @type {Record<string, string[]>} */
    const gained = {
      '.gitignore': [
        "# So are the product's settings, and what its protection is",
        '!.factory/product.json',
        '!.factory/protection/',
      ],
      'eslint.config.mjs': [
        "import { existsSync, readFileSync } from 'node:fs';",
        [
          "// In a repo that the factory was added to, the owner's code isn't checked: what .factory/product.json lists, where a",
          '// path is a name and not a pattern, and whatever is outside the folders and files below.',
          "const settings = new URL('.factory/product.json', import.meta.url);",
          '/** @type {string[]} */',
          'const existing =',
          "  (existsSync(settings) && JSON.parse(readFileSync(settings, 'utf8')).existing) || [];",
          'const checked = [',
          "  ...['apps', 'packages', 'scripts', 'e2e', 'spec', 'docs', 'tasks'],",
          "  ...['.claude', '.factory', '.railway'],",
          "  ...['eslint.config.mjs', 'vitest.config.ts', 'playwright.config.ts'],",
          '];',
          'const owners = [',
          "  ...(existing.length ? ['*', ...checked.map((name) => `!${name}`)] : []),",
          '  ...existing.map(',
          "    (path) => path.replace(/[\\\\?*[\\]{}()!+@#]/g, '\\\\$&') + (path.endsWith('/') ? '**' : ''),",
          '  ),',
          '];',
          '',
        ].join('\n'),
        '      ...owners,',
      ],
      'labels.json': [
        '  { "name": "area:mobile", "color": "BFD4F2", "description": "apps/mobile" },',
        '  { "name": "area:extension", "color": "BFD4F2", "description": "apps/extension" },',
      ],
    };
    // 0.12.1 corrects one example: the old command passes when no test runs.
    const example =
      '      description: The command that proves it, e.g. `pnpm exec vitest run --passWithNoTests=false packages/shared/src/x.test.ts`.';
    const was =
      '      description: The command that proves it, e.g. `pnpm --filter web test -- src/x.test.ts`.';
    /** @type {Record<string, string>} */
    const now = {};
    const added = ['factory-main.json', 'factory-develop.json'].map(
      (f) => `.factory/protection/${f}`,
    );
    for (const file of added) assert.ok(plan.has(file), file);
    for (const [file, contents] of plan) {
      if (added.includes(file)) continue;
      let old = contents;
      if (file === '.github/ISSUE_TEMPLATE/task.yml') {
        assert.ok(String(old).includes(example));
        old = String(old).replace(example, was);
      }
      for (const line of gained[file] ?? []) {
        assert.equal(String(old).split(`${line}\n`).length, 2, `${file} has it once: ${line}`);
        old = String(old).replace(`${line}\n`, '');
      }
      now[file] = createHash('sha256').update(old).digest('hex');
    }
    assert.deepEqual(now, before);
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

  it("keeps Build's worktrees out of git and eslint, so the quality gate leaves the main checkout alone (CP6)", () => {
    assert.match(text('.gitignore'), /^\.claude\/worktrees\/$/m);
    assert.match(text('eslint.config.mjs'), /'\.claude\/\*\*'/);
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

  it('commits the hooks, Operate files, settings and protection, and nothing else under .factory', () => {
    const ignore = text('.gitignore').split('\n');
    assert.deepEqual(
      ignore.filter((line) => line.startsWith('!.factory')),
      ['hooks/', 'operate/', 'product.json', 'protection/'].map((f) => `!.factory/${f}`),
    );
    for (const line of ['.factory/*', '.env*', '!.env.example']) {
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

  it("labels bug reports bug only: needs-triage is Operate's mark for outsiders' issues", () => {
    assert.match(text('.github/ISSUE_TEMPLATE/bug.yml'), /^labels: \['bug'\]$/m);
  });

  it('names the CI job ci, the required status check', () => {
    assert.match(text('.github/workflows/ci.yml'), /\njobs:\n(?:\s*#.*\n)*\s+ci:\n/);
  });

  it('has no workflow that pushes: Railway holds a bot commit until someone approves it', () => {
    const folder = join(TEMPLATES_DIR, 'common', '.github', 'workflows');
    const names = readdirSync(folder);
    assert.deepEqual(names, ['ci.yml']);
    for (const name of names) {
      assert.doesNotMatch(readFileSync(join(folder, name), 'utf8'), /git push/, name);
    }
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

describe('templates/web', () => {
  const plan = planRender([COMMON, WEB], join(tmpdir(), 'factory-nonexistent-dir'), VALUES);
  /** @param {string} file */
  const text = (file) => {
    const contents = plan.get(file);
    assert.ok(contents !== undefined, `${file} is rendered`);
    return String(contents);
  };

  it('only adds files, so it never silently replaces one from common', () => {
    const common = planRender([COMMON], join(tmpdir(), 'factory-nonexistent-dir'), VALUES);
    const web = planRender([WEB], join(tmpdir(), 'factory-nonexistent-dir'), VALUES);
    assert.deepEqual(
      [...web.keys()].filter((f) => common.has(f)),
      [],
    );
  });

  it('has the app, the API, Railway config, the release workflow and the ship scripts', () => {
    for (const file of [
      'apps/web/index.html',
      'apps/web/src/main.tsx',
      'apps/web/src/sentry.ts',
      'apps/web/vite.config.ts',
      'apps/api/src/index.ts',
      'apps/api/src/app.ts',
      'apps/api/src/app.test.ts',
      'apps/api/src/sentry.ts',
      'scripts/release.ts',
      'scripts/release-plan.mjs',
      'scripts/smoke-web.mjs',
      'scripts/staging-sentry.mjs',
      'e2e/smoke.spec.ts',
      '.railway/railway.ts',
      'sentry.config.json',
      '.github/workflows/release.yml',
      '.github/workflows/staging-sentry.yml',
      '.github/workflows/staging-sentry-run.yml',
    ]) {
      assert.ok(plan.has(file), file);
    }
  });

  it('leaves no placeholder unfilled, and names everything after the product', () => {
    for (const [file, contents] of plan) {
      assert.doesNotMatch(String(contents), /(?<!\$)\{\{/, file);
    }
    assert.match(text('apps/web/index.html'), /<title>Screen Compiler<\/title>/);
    assert.equal(JSON.parse(text('apps/web/package.json')).name, '@screen-compiler/web');
    assert.equal(
      JSON.parse(text('apps/api/package.json')).dependencies['@screen-compiler/shared'],
      'workspace:*',
    );
    assert.match(text('e2e/smoke.spec.ts'), /toHaveTitle\('Screen Compiler'\)/);
  });

  it('commits no Sentry DSN until setup adds one, and tags source maps for Sentry', () => {
    assert.deepEqual(JSON.parse(text('sentry.config.json')), { dsn: '' });
    assert.match(
      JSON.parse(text('apps/web/package.json')).scripts.build,
      /sentry-cli sourcemap inject dist/,
    );
    assert.match(text('apps/web/vite.config.ts'), /sourcemap: 'hidden'/);
  });

  it('keeps build-info.json uploadable by railway up, and out of Prettier’s way', () => {
    assert.ok(!text('.gitignore').split('\n').includes('build-info.json'));
    assert.ok(text('.prettierignore').split('\n').includes('build-info.json'));
  });
});

/** @returns {Promise<number>} a port that was free a moment ago */
async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  await new Promise((resolve) => server.close(() => resolve(undefined)));
  assert.ok(address && typeof address === 'object');
  return address.port;
}

// The factory's own Prettier skips *.md and the templates, so this is the offline check that a
// rendered product passes its own `prettier --check .`. The toolchain job runs that check for real
// (and has no factory node_modules), so there it steps aside.
describe('rendered formatting', { skip: process.env.FACTORY_TEST_TOOLCHAIN === '1' }, () => {
  it("every file a web + operate product formats passes the product's Prettier", async () => {
    const prettier = await import('prettier');
    const plan = planRender([COMMON, WEB, OPERATE], tmpdir(), VALUES, { overwrite: true });
    const config = JSON.parse(String(plan.get('.prettierrc.json')));
    const ignored = String(plan.get('.prettierignore'))
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => line.replace(/\/$/, ''));
    /** @type {string[]} */
    const unformatted = [];
    for (const [file, contents] of plan) {
      if (typeof contents !== 'string') continue;
      if (ignored.some((p) => file === p || file.startsWith(`${p}/`))) continue;
      const info = await prettier.getFileInfo(file);
      if (!info.inferredParser) continue;
      const ok = await prettier.check(contents, { ...config, filepath: file });
      if (!ok) unformatted.push(file);
    }
    assert.deepEqual(unformatted, []);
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

  it('web (with operate, as new-repo renders it): installs, passes factory:check, builds, serves /healthz and passes its smoke check', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-toolchain-web-'));
    /** @param {string} command */
    const run = (command) =>
      spawnSync(command, { cwd: dir, shell: true, encoding: 'utf8', timeout: 300_000 });
    /** @type {import('node:child_process').ChildProcess | undefined} */
    let server;
    try {
      renderTemplates([COMMON, WEB, OPERATE], dir, VALUES);
      for (const command of [
        'git init -q -b main',
        'pnpm install --no-frozen-lockfile',
        'pnpm -s factory:check',
        'pnpm -s build',
      ]) {
        const r = run(command);
        assert.equal(r.status, 0, `${command}\n${r.stdout}\n${r.stderr}`);
      }
      const sha = 'abcdef1234567890abcdef1234567890abcdef12';
      writeFileSync(
        join(dir, 'build-info.json'),
        JSON.stringify({ sha, version: '0.1.0', environment: 'production' }),
      );
      const port = await freePort();
      server = spawn(process.execPath, ['apps/api/src/index.ts'], {
        cwd: dir,
        env: { ...process.env, PORT: String(port) },
        stdio: 'ignore',
      });
      const url = `http://127.0.0.1:${port}`;
      const smoke = await promisify(execFile)(
        process.execPath,
        ['scripts/smoke-web.mjs', url, sha, '--no-e2e', '--timeout', '60', '--interval', '0.5'],
        { cwd: dir },
      );
      const result = JSON.parse(smoke.stdout);
      assert.equal(result.ok, true, smoke.stdout);
      assert.deepEqual(
        result.checks.map((/** @type {{ name: string }} */ c) => c.name),
        ['healthz', 'home'],
      );
      const hello = await fetch(`${url}/api/hello`).then((r) => r.json());
      assert.deepEqual(hello, { message: 'Hello from Screen Compiler' });
    } finally {
      server?.kill();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
  });
});

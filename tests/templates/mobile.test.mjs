// @ts-check
// Cycle 3, R1: rendering templates/common, templates/mobile and templates/operate together. The
// toolchain test (install, factory:check, build, and each way the check should fail) needs the
// network and pnpm, so it runs only with FACTORY_TEST_TOOLCHAIN=1, as in plugin-ci's `templates` job.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { mobileSettings, PRODUCT_FILE } from '../../plugins/factory/scripts/lib/product.mjs';
import { isSecretPath } from '../../plugins/factory/guard/lib/rules.mjs';
import {
  TEMPLATES_DIR,
  TemplateError,
  planRender,
  renderTemplates,
  templateValues,
} from '../../plugins/factory/scripts/lib/templates.mjs';

const PRODUCT = { name: 'pocket-player', owner: 'someone', factoryRepo: 'someone/factory' };
const VALUES = templateValues({
  ...PRODUCT,
  mobile: { id: 'com.example.player', stores: ['ios', 'android'] },
});
const SOURCES = ['common', 'mobile', 'operate'].map((name) => join(TEMPLATES_DIR, name));
const NOWHERE = join(tmpdir(), 'factory-nonexistent-dir');

describe('templates/mobile', () => {
  const plan = planRender(SOURCES, NOWHERE, VALUES);
  /** @param {string} file */
  const text = (file) => {
    const contents = plan.get(file);
    assert.ok(contents !== undefined, `${file} is rendered`);
    return String(contents);
  };

  it('has one app, in apps/mobile, and the shared package', () => {
    const apps = [...plan.keys()].filter((f) => f.startsWith('apps/')).map((f) => f.split('/')[1]);
    assert.deepEqual([...new Set(apps)], ['mobile']);
    assert.ok(plan.has('packages/shared/src/index.ts'));
    const app = JSON.parse(text('apps/mobile/package.json'));
    assert.equal(app.dependencies['@pocket-player/shared'], 'workspace:*');
    assert.match(app.dependencies.expo, /^~58\./);
  });

  it('takes the identifier and the stores from its values, and needs both', () => {
    const config = text('apps/mobile/app.config.ts');
    assert.match(config, /bundleIdentifier: 'com\.example\.player'/);
    assert.match(config, /package: 'com\.example\.player'/);
    assert.match(config, /platforms: \['ios', 'android'\]/);
    const android = templateValues({ ...PRODUCT, mobile: { id: 'a.b', stores: ['android'] } });
    const one = planRender(SOURCES, NOWHERE, android).get('apps/mobile/app.config.ts');
    assert.match(String(one), /platforms: \['android'\]/);
    assert.throws(
      () => planRender(SOURCES, NOWHERE, templateValues(PRODUCT)),
      /no value for .*\{\{appId\}\}/,
    );
  });

  it("answers Apple's export-compliance question", () => {
    assert.match(text('apps/mobile/app.config.ts'), /usesNonExemptEncryption: false/);
  });

  it('ignores every signing and store key the guard knows, and all that the common template does', () => {
    const lines = text('.gitignore').split('\n');
    for (const name of [
      '*.p8',
      '*.jks',
      '*.keystore',
      '*.mobileprovision',
      'credentials*.json',
      '*service-account*.json',
      '*service_account*.json',
    ]) {
      assert.ok(lines.includes(name), name);
      assert.ok(isSecretPath(name.replaceAll('*', 'x')) || isSecretPath(name.replaceAll('*', '')));
    }
    const common = readFileSync(join(TEMPLATES_DIR, 'common', '_gitignore'), 'utf8');
    for (const line of common.split(/\r?\n/)) assert.ok(lines.includes(line), line);
  });

  it('commits no Sentry DSN, and uploads to Sentry only in a build that has its token', () => {
    assert.deepEqual(JSON.parse(text('sentry.config.json')), { dsn: '' });
    assert.match(
      text('apps/mobile/app.config.ts'),
      /process\.env\.SENTRY_AUTH_TOKEN\s+\? \['@sentry\/react-native\/expo'\]\s+: \[\]/,
    );
  });

  it('has nothing of a web product in it', () => {
    // These say such a word without using it: a label's description, what Operate redacts, its
    // examples, and an ignore list that keeps every common line.
    const words = new Map([
      ['labels.json', ['Found by Verify on staging', 'apps/web', 'apps/api']],
      ['.gitignore', ['playwright-report/']],
      ['.claude/agents/triager.md', ['Railway', 'apps/api/src/routes/orders.ts']],
      ['.claude/agents/hotfixer.md', ['apps/api/src/cart.test.ts', 'apps/api/src/cart.ts']],
    ]);
    for (const [file, whole] of plan) {
      if (typeof whole !== 'string') continue;
      const contents = (words.get(file) ?? []).reduce(
        (text, word) => text.replace(word, ''),
        whole,
      );
      assert.doesNotMatch(contents, /playwright|railway|staging|apps\/web|apps\/api/i, file);
      assert.doesNotMatch(contents, /(?<!\$)\{\{/, file);
    }
    for (const file of ['playwright.config.ts', 'e2e/README.md', 'scripts/db-migrate.mjs', '_omit'])
      assert.ok(!plan.has(file), file);
  });

  it('ignores every file the common .gitignore does, and what Expo makes', () => {
    const lines = text('.gitignore').split('\n');
    const common = String(planRender([SOURCES[0]], NOWHERE, VALUES).get('.gitignore')).split('\n');
    for (const line of [...common, 'apps/mobile/android/', 'apps/mobile/ios/', '.expo/'])
      assert.ok(lines.includes(line), line);
  });

  it('lints by the same rules as other products', () => {
    const common = String(planRender([SOURCES[0]], NOWHERE, VALUES).get('eslint.config.mjs'));
    /** @param {string} config  everything but the ignored paths and the web app's globals */
    const rules = (config) =>
      config
        .replace(/ignores: \[[^\]]*\]/, '')
        .replace(/const checked = \[.*?\n\];/s, '')
        .replace(/ {2}\{ files: \['apps\/web\/\*\*'\].*\n/, '');
    assert.equal(rules(text('eslint.config.mjs')), rules(common));
  });

  it('keeps CLAUDE.md to 60 lines or fewer', () => {
    assert.ok(text('CLAUDE.md').trimEnd().split('\n').length <= 60);
  });

  it('gives Apple an icon without transparency, which it refuses otherwise', () => {
    const icon = plan.get('apps/mobile/assets/icon.png');
    assert.ok(Buffer.isBuffer(icon));
    assert.equal(icon.readUInt32BE(16), 1024);
    assert.equal(icon.readUInt32BE(20), 1024);
    assert.equal(icon[25], 2, 'colour type RGB');
  });
});

describe("a mobile product, against 0.12.1's", () => {
  // As render.test.mjs has for a website: an extension's change can't reach an app unseen.
  it('renders the same files, byte for byte', () => {
    const values = templateValues({
      ...{ name: 'demo-app', owner: 'acme', factoryRepo: 'acme/factory' },
      mobile: { id: 'com.example.demo', stores: ['ios', 'android'] },
    });
    // The one line that every product gained: the label of an extension's issues.
    const label =
      '  { "name": "area:extension", "color": "BFD4F2", "description": "apps/extension" },\n';
    const plan = planRender(SOURCES, NOWHERE, values);
    assert.ok(String(plan.get('labels.json')).includes(label));
    const now = Object.fromEntries(
      [...plan].map(([file, contents]) => [
        file,
        createHash('sha256')
          .update(file === 'labels.json' ? String(contents).replace(label, '') : contents)
          .digest('hex'),
      ]),
    );
    const before = new URL('../fixtures/mobile-render-0.12.1.json', import.meta.url);
    assert.deepEqual(now, JSON.parse(readFileSync(before, 'utf8')));
  });
});

describe('_omit', () => {
  it('leaves out files and folders of the templates before it, and refuses a stale line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-omit-'));
    try {
      for (const folder of ['a/keep', 'a/drop', 'b'])
        mkdirSync(join(dir, folder), { recursive: true });
      for (const file of ['a/one.txt', 'a/two.txt', 'a/keep/x.txt', 'a/drop/y.txt', 'b/three.txt'])
        writeFileSync(join(dir, file), 'x');
      writeFileSync(join(dir, 'b/_omit'), '# why\ndrop/\none.txt\n');
      const sources = [join(dir, 'a'), join(dir, 'b')];
      assert.deepEqual([...planRender(sources, NOWHERE, {}).keys()].sort(), [
        'keep/x.txt',
        'three.txt',
        'two.txt',
      ]);
      writeFileSync(join(dir, 'b/_omit'), 'gone.txt\n');
      assert.throws(
        () => planRender(sources, NOWHERE, {}),
        (err) => {
          assert.ok(err instanceof TemplateError);
          assert.match(err.message, /gone\.txt/);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// As in render.test.mjs: the toolchain job runs the product's own Prettier instead.
describe('rendered formatting', { skip: process.env.FACTORY_TEST_TOOLCHAIN === '1' }, () => {
  it("every file a mobile product formats passes the product's Prettier", async () => {
    const prettier = await import('prettier');
    const plan = planRender(SOURCES, NOWHERE, VALUES);
    const config = JSON.parse(String(plan.get('.prettierrc.json')));
    /** @type {string[]} */
    const unformatted = [];
    for (const [file, contents] of plan) {
      if (typeof contents !== 'string' || file.startsWith('.factory/')) continue;
      if (!(await prettier.getFileInfo(file)).inferredParser) continue;
      if (!(await prettier.check(contents, { ...config, filepath: file }))) unformatted.push(file);
    }
    assert.deepEqual(unformatted, []);
  });
});

describe('rendered toolchain', { skip: process.env.FACTORY_TEST_TOOLCHAIN !== '1' }, () => {
  it('installs, passes factory:check, tests and builds, and fails on each kind of mistake', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-toolchain-mobile-'));
    /**
     * @param {string} command
     * @param {Record<string, string>} [env]
     */
    const run = (command, env = {}) => {
      const r = spawnSync(command, {
        cwd: dir,
        shell: true,
        encoding: 'utf8',
        timeout: 600_000,
        env: {
          ...process.env,
          EXPO_OFFLINE: '1',
          EXPO_NO_TELEMETRY: '1',
          FACTORY_BASE: '',
          ...env,
        },
      });
      // CI's output is in colour.
      return { status: r.status, out: stripVTControlCharacters(`${r.stdout}\n${r.stderr}`) };
    };
    /**
     * Changes a file, runs factory:check against the first commit, and puts the file back.
     * @param {string} file
     * @param {(text: string) => string} change
     */
    const checkWith = (file, change) => {
      const path = join(dir, ...file.split('/'));
      const before = readFileSync(path, 'utf8');
      const after = change(before);
      assert.notEqual(after, before, `${file} changed`);
      writeFileSync(path, after);
      const result = run('pnpm -s factory:check', { FACTORY_BASE: 'base' });
      writeFileSync(path, before);
      return result;
    };
    const HOME = 'apps/mobile/src/screens/Home.tsx';
    const SHARED = 'packages/shared/src/index.ts';
    try {
      renderTemplates(SOURCES, dir, VALUES);
      const mobile = mobileSettings('com.example.player', ['ios', 'android']);
      writeFileSync(
        join(dir, PRODUCT_FILE),
        `${JSON.stringify({ platforms: ['mobile'], mobile })}\n`,
      );
      for (const command of [
        'git init -q -b main',
        'pnpm install --no-frozen-lockfile',
        'pnpm peers check',
        'pnpm -s factory:check',
        'pnpm -s test',
        'pnpm -s build',
        'git add -A',
        'git -c user.name=t -c user.email=t@example.com commit -qm base',
        'git tag base',
      ]) {
        const r = run(command);
        assert.equal(r.status, 0, `${command}\n${r.out}`);
      }
      assert.equal(run('git status --porcelain').out.trim(), '', 'the build leaves git clean');

      // Only the tests that a change affects run.
      const none = run('pnpm -s factory:check', { FACTORY_BASE: 'base' });
      assert.equal(none.status, 0, none.out);
      assert.doesNotMatch(none.out, /Test Suites: /);
      const screen = checkWith(HOME, (s) => `${s}// changed\n`);
      assert.equal(screen.status, 0, screen.out);
      assert.match(screen.out, /Test Suites: 1 passed, 1 total/);
      assert.doesNotMatch(screen.out, /Test Files/);
      const shared = checkWith(SHARED, (s) => `${s}// changed\n`);
      assert.equal(shared.status, 0, shared.out);
      assert.match(shared.out, /Test Files {2}1 passed/);
      assert.match(shared.out, /Test Suites: 2 passed, 2 total/);
      const settings = checkWith('sentry.config.json', () => '{\n  "dsn": "",\n  "x": 1\n}\n');
      assert.equal(settings.status, 0, settings.out);
      assert.match(settings.out, /Test Suites: 4 passed, 4 total/);

      const type = checkWith(HOME, (s) => `${s}export const n: number = 'x';\n`);
      assert.notEqual(type.status, 0);
      assert.match(type.out, /typecheck failed/);
      const app = checkWith(HOME, (s) => s.replace('{productName}', 'Something else'));
      assert.notEqual(app.status, 0);
      // The unused import would stop at lint first, so this also shows that lint covers the app.
      assert.match(app.out, /lint failed/);
      const test = checkWith(HOME, (s) => s.replace('{productName}', '{productName}!'));
      assert.notEqual(test.status, 0);
      assert.match(test.out, /test failed/);
      // A change that Jest can't trace: where the shared package's import leads.
      const other = join(dir, 'packages', 'shared', 'src', 'other.ts');
      writeFileSync(
        other,
        readFileSync(join(dir, SHARED), 'utf8').replace('Pocket Player', 'Other'),
      );
      const layout = 'apps/mobile/src/screens/Home.test.tsx';
      const literal = readFileSync(join(dir, layout), 'utf8');
      writeFileSync(
        join(dir, layout),
        literal
          .replace('name: productName', "name: 'Pocket Player'")
          .replace(/import \{ productName.*\n/, ''),
      );
      assert.equal(
        run(
          'git add -A && git -c user.name=t -c user.email=t@example.com commit -qm more && git tag -f base',
        ).status,
        0,
      );
      const moved = checkWith('packages/shared/package.json', (s) =>
        s.replace('./src/index.ts', './src/other.ts'),
      );
      assert.notEqual(moved.status, 0, moved.out);
      assert.match(moved.out, /test failed/);

      // Both kinds of test run, so that a known shared failure can't hide a new one in the app.
      const home = readFileSync(join(dir, HOME), 'utf8');
      writeFileSync(join(dir, HOME), home.replace('{productName}', '{productName}!'));
      const both = checkWith(SHARED, (s) => s.replace("'-')", "'_')"));
      writeFileSync(join(dir, HOME), home);
      assert.notEqual(both.status, 0);
      assert.equal(both.out.match(/^factory:check: test failed$/gm)?.length, 2, both.out);
      const sharedTest = checkWith(SHARED, (s) => s.replace("'-')", "'_')"));
      assert.notEqual(sharedTest.status, 0);
      assert.match(sharedTest.out, /test failed/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
  });
});

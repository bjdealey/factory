// @ts-check
// Cycle 4, R1: rendering templates/common and templates/extension together, and the manifest that the
// product's build.mjs writes. The toolchain test (install, factory:check, test, build) needs the network
// and pnpm, so it runs only with FACTORY_TEST_TOOLCHAIN=1, as in plugin-ci's `extension` job.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import {
  PRODUCT_FILE,
  extensionSettings,
  newExtensionKey,
} from '../../plugins/factory/scripts/lib/product.mjs';
import {
  TEMPLATES_DIR,
  operateSources,
  planRender,
  renderTemplates,
  templateValues,
} from '../../plugins/factory/scripts/lib/templates.mjs';

const PRODUCT = { name: 'page-helper', owner: 'someone', factoryRepo: 'someone/factory' };
const VALUES = templateValues({ ...PRODUCT, description: 'Marks what matters on a page.' });
const SOURCES = [
  ...['common', 'extension'].map((name) => join(TEMPLATES_DIR, name)),
  ...operateSources(['extension']),
];
const NOWHERE = join(tmpdir(), 'factory-nonexistent-dir');
const SITES = ['https://www.example.com/*', 'https://*.example.org/shop/*'];
const KEY = newExtensionKey();
const SHA = '0123456789abcdef0123456789abcdef01234567';

/** @param {string} dir */
function render(dir) {
  renderTemplates(SOURCES, dir, VALUES);
  const extension = extensionSettings(SITES, ['alarms'], KEY);
  const settings = { ...PRODUCT, platforms: ['extension'], extension };
  mkdirSync(dirname(join(dir, PRODUCT_FILE)), { recursive: true });
  writeFileSync(join(dir, PRODUCT_FILE), `${JSON.stringify(settings)}\n`);
}

describe('templates/extension', () => {
  const plan = planRender(SOURCES, NOWHERE, VALUES);
  /** @param {string} file */
  const text = (file) => {
    const contents = plan.get(file);
    assert.ok(contents !== undefined, `${file} is rendered`);
    return String(contents);
  };

  it('has one app, in apps/extension, which uses the shared package', () => {
    const apps = [...plan.keys()].filter((f) => f.startsWith('apps/')).map((f) => f.split('/')[1]);
    assert.deepEqual([...new Set(apps)], ['extension']);
    const app = JSON.parse(text('apps/extension/package.json'));
    assert.equal(app.dependencies['@page-helper/shared'], 'workspace:*');
    assert.match(text('apps/extension/src/badge.ts'), /from '@page-helper\/shared'/);
  });

  it('has nothing of a site in it', () => {
    for (const [file, contents] of plan) {
      if (typeof contents !== 'string') continue;
      // Playwright's own option for a proxy.
      const words = contents.replace("'--no-proxy-server'", '');
      assert.doesNotMatch(words, /railway|staging|\bserver\b|database|sentry/i, file);
      assert.doesNotMatch(contents, /apps\/(web|api|mobile)/, file);
      assert.doesNotMatch(contents, /(?<!\$)\{\{/, file);
    }
    for (const file of ['e2e/README.md', 'playwright.config.ts', 'scripts/db-migrate.mjs', '_omit'])
      assert.ok(!plan.has(file), file);
  });

  it('has what Operate needs, but for the Sentry workflow and script', () => {
    for (const file of [
      ...['.factory/operate/TRIAGE.md', '.factory/operate/operate-log.mjs'],
      ...['.claude/agents/triager.md', '.claude/agents/hotfixer.md'],
    ])
      assert.ok(plan.has(file), file);
    for (const file of plan.keys()) assert.doesNotMatch(file, /sentry/i);
  });

  it('ignores every file the common .gitignore does, and private keys', () => {
    const lines = text('.gitignore').split('\n');
    const common = String(planRender([SOURCES[0]], NOWHERE, VALUES).get('.gitignore')).split('\n');
    for (const line of [...common, '*.pem', '*.key']) assert.ok(lines.includes(line), line);
  });

  it('lints by the same rules as other products', () => {
    const common = String(planRender([SOURCES[0]], NOWHERE, VALUES).get('eslint.config.mjs'));
    /** @param {string} config  everything but the checked paths and the app's globals */
    const rules = (config) =>
      config
        .replace(/const checked = \[.*?\n\];/s, '')
        .replace(/ {2}\{\s*files: \['apps\/.*?\n?(?=\);)/s, '');
    assert.equal(rules(text('eslint.config.mjs')), rules(common));
  });

  it('has the labels of other products, but for the ones about their apps', () => {
    /** @param {string} file @returns {string[]} */
    const names = (file) => JSON.parse(file).map((/** @type {{ name: string }} */ l) => l.name);
    const common = names(String(planRender([SOURCES[0]], NOWHERE, VALUES).get('labels.json')));
    const others = ['sentry', 'area:web', 'area:api', 'area:mobile'];
    assert.deepEqual(
      names(text('labels.json')),
      common.filter((name) => !others.includes(name)),
    );
  });

  it('keeps CLAUDE.md to 60 lines or fewer', () => {
    assert.ok(text('CLAUDE.md').trimEnd().split('\n').length <= 60);
  });

  it('leaves what the owner approves out of manifest.base.json', () => {
    assert.deepEqual(Object.keys(JSON.parse(text('apps/extension/manifest.base.json'))), [
      ...['manifest_version', 'name', 'description', 'icons', 'action', 'background'],
      ...['options_ui', 'content_scripts'],
    ]);
  });

  it('has an icon of the size it says', () => {
    const icon = plan.get('apps/extension/public/icon-128.png');
    assert.ok(Buffer.isBuffer(icon));
    assert.deepEqual([icon.readUInt32BE(16), icon.readUInt32BE(20)], [128, 128]);
  });
});

// With a stand-in for Vite, which writes an empty file for each script and page: the manifest is all ours.
describe('build.mjs', () => {
  let dir = '';
  const at = (/** @type {string} */ path) => join(dir, ...path.split('/'));
  /** @param {Record<string, string>} [env] */
  const build = (env = { FACTORY_SHA: SHA }) => {
    const r = spawnSync(process.execPath, [at('apps/extension/scripts/build.mjs')], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, FACTORY_SHA: '', ...env },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const manifest = () => JSON.parse(readFileSync(at('apps/extension/dist/manifest.json'), 'utf8'));
  /**
   * Builds with one JSON file changed, and puts the file back.
   * @param {string} file @param {(json: any) => void} change
   */
  const buildWith = (file, change) => {
    const was = readFileSync(at(file), 'utf8');
    const json = JSON.parse(was);
    change(json);
    writeFileSync(at(file), JSON.stringify(json));
    try {
      return build();
    } finally {
      writeFileSync(at(file), was);
    }
  };

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'factory-extension-'));
    render(dir);
    mkdirSync(at('node_modules/vite'), { recursive: true });
    writeFileSync(at('node_modules/vite/package.json'), '{"type":"module","exports":"./index.js"}');
    writeFileSync(
      at('node_modules/vite/index.js'),
      `import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
export async function build({ build: b }) {
  const names = b.lib ? [b.lib.fileName()] : b.rollupOptions.input.map((f) => basename(f));
  for (const name of names) writeFileSync(join(b.outDir, name), '');
}
`,
    );
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("writes the owner's sites and permissions, the key, the version and the policy", () => {
    const r = build();
    assert.equal(r.status, 0, r.out);
    const m = manifest();
    assert.equal(m.name, 'Page Helper');
    assert.deepEqual(m.host_permissions, SITES);
    assert.deepEqual(m.content_scripts, [
      { matches: SITES, js: ['content.js'], run_at: 'document_idle' },
    ]);
    assert.deepEqual(m.permissions, ['storage', 'alarms']);
    assert.equal(m.key, KEY);
    assert.equal(m.version, '0.0.0.1');
    assert.deepEqual(m.content_security_policy, {
      extension_pages:
        "default-src 'self'; script-src 'self'; object-src 'none'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data:; form-action 'none'; connect-src 'self' https://www.example.com " +
        'https://*.example.org https://example.org',
    });
    const info = JSON.parse(readFileSync(at('apps/extension/dist/build-info.json'), 'utf8'));
    assert.deepEqual(info, { sha: SHA, version: '0.0.0' });
    for (const file of ['content.js', 'worker.js', 'settings.html', 'icon-128.png'])
      assert.ok(existsSync(at(`apps/extension/dist/${file}`)), file);
  });

  it('takes the version from package.json, and leaves nothing of the last build', () => {
    writeFileSync(at('apps/extension/dist/old.js'), '');
    const r = buildWith('package.json', (p) => (p.version = '1.2.3'));
    assert.equal(r.status, 0, r.out);
    assert.equal(manifest().version, '1.2.3');
    assert.ok(!existsSync(at('apps/extension/dist/old.js')));
  });

  it("shortens a description that Chrome wouldn't take", () => {
    const r = buildWith(
      'apps/extension/manifest.base.json',
      (m) => (m.description = 'x'.repeat(200)),
    );
    assert.equal(r.status, 0, r.out);
    assert.equal(manifest().description.length, 132);
    // An emoji is two of what a string counts, and Chrome doesn't load a manifest with half of one.
    const emoji = buildWith(
      'apps/extension/manifest.base.json',
      (m) => (m.description = `${'x'.repeat(130)}😀${'x'.repeat(50)}`),
    );
    assert.equal(emoji.status, 0, emoji.out);
    assert.equal(manifest().description, `${'x'.repeat(130)}…`);
  });

  it('refuses a manifest.base.json that decides what the owner approves', () => {
    const fields = ['version', 'key', 'permissions', 'host_permissions', 'content_security_policy'];
    for (const field of fields) {
      const r = buildWith('apps/extension/manifest.base.json', (m) => (m[field] = 'x'));
      assert.equal(r.status, 1, field);
      assert.ok(r.out.includes(`manifest.base.json has ${field}:`), r.out);
    }
    const sites = buildWith('apps/extension/manifest.base.json', (m) => {
      m.content_scripts[0].matches = ['https://other.example/*'];
    });
    assert.equal(sites.status, 1);
    assert.match(sites.out, /has content_scripts\.matches:/);
  });

  it('refuses a script without a source, and one outside src', () => {
    for (const [name, message] of [
      ['gone.js', /src has no file for it/],
      ['../../../x.js', /use a plain file name/],
    ]) {
      const r = buildWith('apps/extension/manifest.base.json', (m) => {
        m.content_scripts[0].js = [name];
      });
      assert.equal(r.status, 1, String(name));
      assert.match(r.out, /** @type {RegExp} */ (message));
    }
  });

  it('refuses an extension without a worker, or with a classic one', () => {
    for (const background of [undefined, { service_worker: 'worker.js' }]) {
      const r = buildWith('apps/extension/manifest.base.json', (m) => (m.background = background));
      assert.equal(r.status, 1);
      assert.match(r.out, /background\./);
    }
  });

  it('refuses settings without an extension, or without its key, sites or permissions', () => {
    for (const change of [
      (/** @type {any} */ s) => delete s.extension,
      (/** @type {any} */ s) => delete s.extension.key,
      (/** @type {any} */ s) => (s.extension.sites = []),
      (/** @type {any} */ s) => delete s.extension.permissions,
    ]) {
      const r = buildWith(PRODUCT_FILE, change);
      assert.equal(r.status, 1);
      assert.match(r.out, /product\.json has no extension with a key, sites and permissions/);
    }
  });
});

// As in render.test.mjs: the toolchain job runs the product's own Prettier instead.
describe('rendered formatting', { skip: process.env.FACTORY_TEST_TOOLCHAIN === '1' }, () => {
  it("every file an extension formats passes the product's Prettier", async () => {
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
    const dir = mkdtempSync(join(tmpdir(), 'factory-toolchain-extension-'));
    /** @param {string} command @param {Record<string, string>} [env] */
    const run = (command, env = {}) => {
      const r = spawnSync(command, {
        cwd: dir,
        shell: true,
        encoding: 'utf8',
        timeout: 600_000,
        env: { ...process.env, FACTORY_BASE: '', FACTORY_SHA: '', ...env },
      });
      return { status: r.status, out: stripVTControlCharacters(`${r.stdout}\n${r.stderr}`) };
    };
    /** @param {string} file @param {string} from @param {string} to @param {RegExp} failure */
    const failsWith = (file, from, to, failure) => {
      const path = join(dir, ...file.split('/'));
      const was = readFileSync(path, 'utf8');
      assert.ok(was.includes(from), `${file} has ${from}`);
      writeFileSync(path, was.replace(from, to));
      const r = run('pnpm -s factory:check', { FACTORY_BASE: 'base' });
      writeFileSync(path, was);
      assert.notEqual(r.status, 0, r.out);
      assert.match(r.out, failure);
    };
    try {
      render(dir);
      for (const command of [
        'git init -q -b main',
        'pnpm install --no-frozen-lockfile',
        'pnpm peers check',
        'pnpm -s factory:check',
        'pnpm -s test',
        'git add -A',
        'git -c user.name=t -c user.email=t@example.com commit -qm base',
        'git tag base',
        'pnpm -s build',
      ]) {
        const r = run(command);
        assert.equal(r.status, 0, `${command}\n${r.out}`);
      }
      assert.equal(run('git status --porcelain').out.trim(), '', 'the build leaves git clean');

      const dist = join(dir, 'apps', 'extension', 'dist');
      // A library's documentation can have an example of what the check refuses.
      const badge = join(dir, 'apps', 'extension', 'src', 'badge.ts');
      const was = readFileSync(badge, 'utf8');
      writeFileSync(
        badge,
        `/** Such as: new EventSource('/stream'); eval (x) */\nexport const documented = String(Date.now());\n/*! A licence */\n${was}\nconsole.debug(documented);\n`,
      );
      const documented = run(
        'pnpm -s build && node apps/extension/scripts/check-package.mjs apps/extension/dist',
      );
      assert.equal(documented.status, 0, documented.out);
      assert.match(readFileSync(join(dist, 'content.js'), 'utf8'), /A licence/);
      writeFileSync(badge, was);
      assert.equal(run('pnpm -s build').status, 0);
      const read = (/** @type {string} */ file) => readFileSync(join(dist, file), 'utf8');
      assert.equal(JSON.parse(read('build-info.json')).sha, run('git rev-parse HEAD').out.trim());
      const checked = run(
        'node apps/extension/scripts/check-package.mjs apps/extension/dist --sha ' +
          run('git rev-parse HEAD').out.trim(),
      );
      assert.equal(checked.status, 0, checked.out);
      const files = readdirSync(dist, { recursive: true }).map(String);
      assert.ok(!files.some((f) => f.endsWith('.map')), files.join(' '));
      // A content script is a classic script, so it can neither import nor export.
      assert.doesNotMatch(read('content.js'), /^\s*(import|export)\b/m);
      assert.match(read('content.js'), /Page Helper/);
      assert.match(read('worker.js'), /openOptionsPage/);
      const page = read('settings.html');
      const src = page.match(/<script type="module"[^>]* src="\.\/([^"]+)"/)?.[1];
      assert.ok(src && existsSync(join(dist, src)), page);

      // What a library may do: read NODE_ENV, and load a part of itself later.
      const source = (/** @type {string} */ file) => join(dir, 'apps', 'extension', 'src', file);
      const sources = ['worker.ts', 'content.ts'].map((f) => [
        source(f),
        readFileSync(source(f), 'utf8'),
      ]);
      const library = `
if (process.env.NODE_ENV !== 'production') console.log('development');
void import('./stored.ts').then((m) => console.log(m.defaults));`;
      for (const [file, was] of sources) writeFileSync(file, `${was}${library}`);
      const whole = run('pnpm -s build');
      assert.equal(whole.status, 0, whole.out);
      for (const file of ['worker.js', 'content.js'])
        assert.doesNotMatch(read(file), /process\.env|\bimport\s*\(/, file);
      writeFileSync(source('late.css'), 'p { color: red; }\n');
      writeFileSync(source('content.ts'), `import './late.css';\n${sources[1][1]}`);
      const styled = run('pnpm -s build');
      assert.notEqual(styled.status, 0, 'styles that nothing would load');
      assert.match(styled.out, /content\.js also made .*\.css/);
      for (const [file, was] of sources) writeFileSync(file, was);
      rmSync(source('late.css'));

      failsWith(
        'apps/extension/src/worker.ts',
        'openOptionsPage',
        'openOptionPage',
        /typecheck failed/,
      );
      failsWith(
        'apps/extension/src/worker.ts',
        'void chrome',
        'const x = 1; void chrome',
        /lint failed/,
      );
      failsWith(
        'apps/extension/src/stored.ts',
        'showTitle: true',
        'showTitle: false',
        /test failed/,
      );
      failsWith('packages/shared/src/index.ts', "'-')", "'_')", /test failed/);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
  });
});

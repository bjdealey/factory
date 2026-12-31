// @ts-check
// Cycle 4, R2 and R3: check-package.mjs, on built folders that are each wrong in one way.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL(
    '../../plugins/factory/templates/extension/apps/extension/scripts/check-package.mjs',
    import.meta.url,
  ),
);
const SHA = '0123456789abcdef0123456789abcdef01234567';
const SITES = ['https://www.example.com/*', 'https://*.example.org/shop/*'];
const POLICY =
  "default-src 'self'; script-src 'self'; object-src 'none'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; form-action 'none'; connect-src 'self' https://www.example.com " +
  'https://*.example.org https://example.org';

describe('check-package.mjs', () => {
  let root = '';
  const dist = () => join(root, 'apps', 'extension', 'dist');
  /** @param {string} file @param {unknown} contents  text, or an object to write as JSON */
  const put = (file, contents) => {
    const path = join(root, ...file.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof contents === 'string' ? contents : JSON.stringify(contents));
  };
  const built = (/** @type {string} */ file, /** @type {unknown} */ contents) =>
    put(`apps/extension/dist/${file}`, contents);
  /** @returns {any} */
  const manifest = () => ({
    manifest_version: 3,
    name: 'Page Helper',
    description: 'Marks what matters.',
    version: '1.2.3',
    key: 'KEY',
    icons: { 128: 'icon.png' },
    action: { default_title: 'Page Helper' },
    background: { service_worker: 'worker.js', type: 'module' },
    options_ui: { page: 'settings.html', open_in_tab: true },
    permissions: ['storage'],
    host_permissions: SITES,
    content_scripts: [{ matches: SITES, js: ['content.js'], run_at: 'document_idle' }],
    content_security_policy: { extension_pages: POLICY },
  });
  const check = (args = [dist()]) => {
    const script = join(root, 'apps', 'extension', 'scripts', 'check-package.mjs');
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: tmpdir() });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  /** The one problem's rule and detail. @param {string[]} [args] */
  const only = (args) => {
    const r = check(args);
    assert.equal(r.status, 1, r.out + r.err);
    const { ok, problems } = JSON.parse(r.out);
    assert.equal(ok, false);
    assert.equal(problems.length, 1, r.out);
    return problems[0];
  };
  /** @param {(m: any) => void} change @param {string} rule @param {RegExp} detail */
  const refuses = (change, rule, detail) => {
    const m = manifest();
    change(m);
    built('manifest.json', m);
    const found = only();
    assert.equal(found.rule, rule);
    assert.match(found.detail, detail);
  };

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'factory-package-'));
    mkdirSync(join(root, 'apps', 'extension', 'scripts'), { recursive: true });
    cpSync(SCRIPT, join(root, 'apps', 'extension', 'scripts', 'check-package.mjs'));
  });
  after(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => {
    rmSync(dist(), { recursive: true, force: true });
    put('package.json', { version: '1.2.3' });
    put('.factory/product.json', {
      extension: { key: 'KEY', sites: SITES, permissions: ['storage'] },
    });
    built('manifest.json', manifest());
    built('build-info.json', { sha: SHA, version: '1.2.3' });
    built('icon.png', 'x');
    built('worker.js', "fetch('https://www.example.com/api');");
    built('content.js', "chrome.runtime.sendMessage('prefetching');");
    built('settings.html', '<script type="module" src="./assets/settings.js"></script>');
    built('assets/settings.js', 'const a = 1;');
  });

  it('accepts what the owner approved, also from another folder, and calls in the worker', () => {
    for (const args of [[dist()], [dist(), '--sha', SHA]]) {
      const r = check(args);
      assert.equal(r.status, 0, r.out + r.err);
      assert.deepEqual(JSON.parse(r.out), { ok: true, problems: [] });
    }
  });

  it('accepts a toolbar button with a popup, and 0.0.0.1 before the first release', () => {
    const m = manifest();
    m.action = { default_popup: 'popup.html', default_icon: { 16: 'icon.png' } };
    m.version = '0.0.0.1';
    built('manifest.json', m);
    built('popup.html', '<p>Hello</p>');
    put('package.json', { version: '0.0.0' });
    assert.equal(check().status, 0, check().out);
  });

  it('accepts sound markup, however it names its files', () => {
    const m = manifest();
    m.options_ui.page = './settings.html?a=1#top';
    built('manifest.json', m);
    built('my icon&.png', 'x');
    built(
      'settings.html',
      `<!-- <img src="gone.png"> --><link rel="canonical" href="/"><img src="my%20icon&amp;.png">
<script data-a="1 > 0" src=assets/settings.js></script>`,
    );
    assert.equal(check().status, 0, check().out);
  });

  it('refuses code in a file that it would not read', () => {
    refuses((m) => (m.content_scripts[0].js = ['icon.png']), 'manifest', /icon\.png.* end in \.js/);
    refuses((m) => (m.background.service_worker = 'icon.png'), 'manifest', /end in \.js/);
    refuses((m) => (m.action.default_popup = 'icon.png'), 'manifest', /end in \.html/);
    built('manifest.json', manifest());
    built('settings.html', '<script src=icon.png></script>');
    assert.match(only().detail, /runs icon\.png/);
    built('settings.html', '');
    built('popup.xhtml', '<script src="https://e.example/a.js"></script>');
    assert.match(only().detail, /popup\.xhtml is a kind of page/);
  });

  it('finds code from the network however it is written', () => {
    for (const [file, text] of [
      ['worker.js', 'import "HTTPS://e.example/a.js";'],
      ['worker.js', 'import/* x */"https://e.example/a.js";'],
      ['worker.js', 'eval/* x */("1");'],
      ['settings.html', '<script data-a="1 > 0" src="https://e.example/a.js"></script>'],
      ['content.css', '@import url(https://e.example/a.css);'],
    ]) {
      built(file, text);
      assert.equal(only().rule, 'remote-code', text);
      built(file, '');
    }
  });

  it('refuses a site too many, one too few, and another one for a content script', () => {
    const more = [...SITES, 'https://other.example/*'];
    refuses((m) => (m.host_permissions = more), 'sites', /host_permissions has .*other\.example/);
    refuses((m) => (m.host_permissions = [SITES[0]]), 'sites', /host_permissions/);
    refuses((m) => delete m.host_permissions, 'sites', /has nothing/);
    refuses((m) => (m.content_scripts[0].matches = more), 'sites', /content_scripts\.matches/);
    refuses((m) => (m.host_permissions = ['<all_urls>']), 'sites', /<all_urls>/);
  });

  it('refuses another permission, key, version and policy, each by its own rule', () => {
    refuses((m) => m.permissions.push('tabs'), 'permissions', /tabs/);
    refuses((m) => (m.permissions = []), 'permissions', /approved \["storage"\]/);
    refuses((m) => (m.key = 'OTHER'), 'key', /product\.json/);
    refuses((m) => (m.version = '1.2.4'), 'version', /"1\.2\.4", not "1\.2\.3"/);
    const policy = (/** @type {string} */ text) => (/** @type {any} */ m) =>
      (m.content_security_policy.extension_pages = text);
    refuses(policy(`${POLICY} https://other.example`), 'policy', /other\.example/);
    refuses(policy(POLICY.replace("script-src 'self'", "script-src 'self' *")), 'policy', /\*/);
    refuses((m) => delete m.content_security_policy, 'policy', /is nothing/);
  });

  it('refuses a manifest field that the factory has not checked, by name', () => {
    for (const field of [
      ...['optional_host_permissions', 'optional_permissions', 'externally_connectable'],
      ...['web_accessible_resources', 'update_url', 'declarative_net_request', 'commands'],
    ])
      refuses((m) => (m[field] = []), 'manifest', new RegExp(`^${field} isn't allowed`));
    for (const field of ['all_frames', 'world', 'match_about_blank'])
      refuses(
        (m) => (m.content_scripts[0][field] = true),
        'manifest',
        new RegExp(`content_scripts\\.${field} isn't allowed`),
      );
    refuses(
      (m) => (m.content_security_policy.sandbox = 'x'),
      'manifest',
      /content_security_policy\.sandbox/,
    );
    refuses((m) => (m.manifest_version = 2), 'manifest', /manifest_version must be 3/);
  });

  it('refuses a file that the manifest or a page names and that is not there', () => {
    refuses((m) => (m.icons[48] = 'small.png'), 'missing-file', /small\.png/);
    refuses((m) => (m.content_scripts[0].css = ['content.css']), 'missing-file', /content\.css/);
    refuses((m) => (m.action.default_popup = 'Settings.html'), 'missing-file', /Settings\.html/);
    refuses((m) => (m.action.default_popup = '../../page.html'), 'missing-file', /page/);
    built('manifest.json', manifest());
    rmSync(join(dist(), 'assets'), { recursive: true });
    assert.match(only().detail, /settings\.html needs \.\/assets\/settings\.js/);
  });

  it('refuses code from the network, and code made from text, in any file', () => {
    for (const [file, text] of [
      ['worker.js', "import 'https://cdn.example/x.js';"],
      ['worker.js', "import{a}from'//cdn.example/x.js';"],
      ['worker.js', "importScripts('https://cdn.example/x.js');"],
      ['assets/settings.js', "const a = await import('https://cdn.example/x.js');"],
      ['assets/settings.js', 'window.eval("1");'],
      ['worker.js', 'new Function("return 1")();'],
      ['content.js', 'eval ("1");'],
      ['other.html', '<script async src="https://cdn.example/x.js"></script>'],
      ['other.html', '<script src=//cdn.example/x.js></script>'],
    ]) {
      const was = check();
      assert.equal(was.status, 0, was.out);
      built(file, `const start = 1;\n${text}`);
      const found = only();
      assert.equal(found.rule, 'remote-code', text);
      assert.ok(found.detail.startsWith(`${file}:2 `), found.detail);
      rmSync(join(dist(), 'other.html'), { force: true });
      built('worker.js', '');
      built('content.js', '');
      built('assets/settings.js', '');
    }
  });

  it('refuses each way for a content script to reach the network by itself', () => {
    for (const [text, name] of [
      ["fetch('/x')", 'fetch'],
      ['const f = globalThis.fetch;', 'fetch'],
      ['new XMLHttpRequest()', 'XMLHttpRequest'],
      ["navigator.sendBeacon('/x')", 'sendBeacon'],
      ["new WebSocket('wss://x')", 'WebSocket'],
      ["new EventSource('/x')", 'EventSource'],
      ["new WebTransport('https://x')", 'WebTransport'],
      ["import('./x.js')", 'import('],
    ]) {
      built('content.js', `\n${text}`);
      const found = only();
      assert.equal(found.rule, 'page-network', text);
      assert.ok(found.detail.startsWith(`content.js:2 has ${name}`), found.detail);
    }
  });

  it('refuses a source map, and a build of another commit', () => {
    built('worker.js.map', '{}');
    assert.equal(only().rule, 'source-map');
    rmSync(join(dist(), 'worker.js.map'));
    built('worker.js', '//# sourceMappingURL=data:x');
    assert.equal(only().rule, 'source-map');
    built('worker.js', '');
    const other = 'f'.repeat(40);
    assert.deepEqual(only([dist(), '--sha', other]), {
      rule: 'sha',
      detail: `it was built from "${SHA}", not ${other}`,
    });
  });

  it('never passes what it can not read', () => {
    assert.equal(only([join(root, 'nowhere')]).rule, 'manifest');
    built('manifest.json', '{');
    assert.match(only().detail, /manifest\.json can't be read/);
    built('manifest.json', []);
    assert.match(only().detail, /isn't an object/);
    built('manifest.json', { ...manifest(), content_scripts: 'x', icons: undefined });
    assert.match(only().detail, /content_scripts must be a list/);
    built('manifest.json', manifest());
    for (const settings of [{}, { extension: { key: 'KEY', sites: [], permissions: [] } }]) {
      put('.factory/product.json', settings);
      assert.match(only().detail, /no sites, permissions and key/);
    }
    put('.factory/product.json', '{');
    assert.equal(check().status, 1);
  });

  it('exits 2 for bad usage', () => {
    for (const args of [[], [dist(), 'x'], [dist(), '--sha', 'main'], [dist(), '--other']])
      assert.equal(check(args).status, 2, args.join(' '));
  });
});

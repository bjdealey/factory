// @ts-check
// Cycle 5, R1.4: the pictures in the spec PR's body. It runs on real git repos, with a bare one as `origin`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digestOf } from '../../plugins/factory/scripts/lib/design.mjs';

const at = (/** @type {string} */ path) => fileURLToPath(new URL(path, import.meta.url));
const CLI = at('../../plugins/factory/scripts/design-pictures.mjs');

/** A PNG's first bytes. @param {number} width */
const png = (width) => {
  const start = Buffer.from('89504e470d0a1a0a0000000d494844520000000000000064', 'hex');
  start.writeUInt32BE(width, 16);
  return start;
};

describe('design-pictures.mjs', () => {
  /** @type {string[]} */
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
  });

  /** A product on its spec branch, whose main has no design. */
  function product() {
    const base = mkdtempSync(join(tmpdir(), 'factory-pictures-'));
    dirs.push(base);
    const root = join(base, 'product');
    const design = join(root, 'spec', 'design');
    mkdirSync(design, { recursive: true });
    const git = (/** @type {string[]} */ ...args) => {
      const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
      const set = [...who, '-c', 'commit.gpgsign=false'];
      const out = spawnSync('git', [...set, ...args], { cwd: root, encoding: 'utf8' });
      assert.equal(out.status, 0, `git ${args.join(' ')}: ${out.stderr}`);
      return out.stdout.trim();
    };
    git('init', '-q', '--bare', '-b', 'main', join(base, 'origin.git'));
    git('init', '-q', '-b', 'main');
    git('remote', 'add', 'origin', pathToFileURL(join(base, 'origin.git')).href);
    git('commit', '-q', '--allow-empty', '-m', 'x');
    git('push', '-q', 'origin', 'main');
    git('switch', '-q', '-c', 'factory/spec');
    writeFileSync(
      join(base, 'repo.json'),
      JSON.stringify({ nameWithOwner: 'tester/demo-app', name: 'demo-app' }),
    );

    /** @type {Record<string, string>} */
    const digests = {};
    const write = (/** @type {string} */ name, /** @type {any} */ text) =>
      writeFileSync(
        join(design, name),
        typeof text === 'string' || Buffer.isBuffer(text) ? text : JSON.stringify(text),
      );
    /** Draws a page and its two pictures. @param {string} name @param {string} text */
    const draw = (name, text) => {
      const html = `<p>${text}</p>\n`;
      write(`${name}.html`, html);
      for (const end of ['', '.dark']) write(`${name}${end}.png`, png(720));
      digests[`${name}.html`] = digestOf(Buffer.from(html));
      write('digests.json', digests);
    };
    const save = () => {
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', 'x');
      git('push', '-q', 'origin', 'HEAD');
      return git('rev-parse', 'HEAD');
    };
    const screen = (/** @type {string} */ id, /** @type {string} */ title) => ({
      ...{ id, title, width: 360 },
      states: {
        ...{ 'first-use': `${id}.first.html`, 'in-use': `${id}.html` },
        ...{ 'nothing-found': null, failed: null },
      },
      why: { 'nothing-found': 'no search', failed: 'it reads nothing' },
    });
    write('reference.json', { source: null, why: 'none could be reached' });
    write('screens.json', {
      screens: [screen('list', 'The "best" <list>'), screen('setup', 'Setup')],
      dark: true,
    });
    for (const id of ['list', 'setup'])
      for (const end of ['', '.first']) draw(`${id}${end}`, `${id}${end}`);
    const run = (/** @type {string[]} */ ...args) => {
      const env = {
        ...process.env,
        FACTORY_GH_BIN: at('gh-stub.mjs'),
        GH_STUB_DIR: base,
      };
      const out = spawnSync(process.execPath, [CLI, ...args], { cwd: root, env, encoding: 'utf8' });
      return { code: out.status, out: out.stdout, err: out.stderr };
    };
    return { base, root, git, screen, write, draw, save, run };
  }

  it('shows each picture at an address with the commit in it, which works in a private repo', () => {
    const p = product();
    const commit = p.save();
    const { code, out, err } = p.run();
    assert.equal(code, 0, err);
    const at = (/** @type {string} */ name) =>
      `https://github.com/tester/demo-app/blob/${commit}/spec/design/${name}.png?raw=true`;
    assert.deepEqual(
      [...out.matchAll(/src="([^"]+)"/g)].map((m) => m[1]),
      ['list.first', 'list', 'setup.first', 'setup'].flatMap((n) => [at(n), at(`${n}.dark`)]),
    );
    assert.match(out, /^## How it looks\n\nMerging this PR approves these screens\.\n/);
    assert.match(out, /\n### The &#34;best&#34; &#60;list&#62;\n\nFirst use:\n\n<img /);
    assert.match(out, /\nIn use, dark:\n\n<img [^>]*width="360" alt="Setup: In use, dark">\n/);
    assert.doesNotMatch(out, /raw\.githubusercontent|factory\/spec/);
  });

  it('shows only the screens that the PR changes, and says so when it changes none', () => {
    const p = product();
    p.save();
    p.git('push', '-q', 'origin', 'HEAD:main');
    const none = p.run();
    assert.equal(none.code, 0, none.err);
    assert.match(none.out, /This PR draws no screen and changes none\./);
    p.draw('setup', 'another');
    p.save();
    const { out } = p.run();
    assert.deepEqual(
      [...out.matchAll(/^### (.+)$/gm)].map((m) => m[1]),
      ['Setup'],
    );
  });

  it('names a screen that main has and the PR takes out, and calls nobody', () => {
    const p = product();
    const named = { ...p.screen('setup', 'Ask @someone about #1'), width: 400 };
    p.write('screens.json', { screens: [p.screen('list', 'List'), named], dark: true });
    p.save();
    p.git('push', '-q', 'origin', 'HEAD:main');
    p.write('screens.json', { screens: [p.screen('list', 'List')], dark: true });
    p.save();
    const { code, out, err } = p.run();
    assert.equal(code, 0, err);
    assert.match(out, /\nNo longer in the design: Ask @\u200bsomeone about #\u200b1\.\n/);
  });

  it('refuses a design that is not whole, committed and pushed', () => {
    const p = product();
    const refuses = (/** @type {RegExp} */ why) => {
      const { code, out, err } = p.run();
      assert.deepEqual([code, out], [1, ''], err);
      assert.match(err, why);
    };
    refuses(/aren't committed: commit them first/);
    p.git('add', '-A');
    p.git('commit', '-q', '-m', 'x');
    refuses(/factory\/spec on GitHub isn't at the commit/);
    p.save();
    assert.equal(p.run().code, 0);
    rmSync(join(p.root, 'spec/design/list.png'));
    p.save();
    refuses(/list\.png: it's missing.*check-design\.mjs must exit 0/);
  });

  it("refuses a picture that git ignores, since GitHub wouldn't have it", () => {
    const p = product();
    writeFileSync(join(p.root, '.gitignore'), '*.dark.png\n');
    p.save();
    const { code, err } = p.run();
    assert.equal(code, 1);
    assert.match(err, /a picture isn't committed: .*list\.first\.dark\.png/);
  });

  it('prints nothing without a design, and says when GitHub cannot be read', () => {
    const p = product();
    p.save();
    assert.equal(p.run('--more').code, 2);
    rmSync(join(p.base, 'repo.json'));
    assert.equal(p.run().code, 4);
    rmSync(join(p.root, 'spec/design'), { recursive: true });
    const none = p.run();
    assert.deepEqual([none.code, none.out], [0, ''], none.err);
  });
});

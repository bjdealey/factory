// @ts-check
// Cycle 4, R3: a rendered extension's flows pass, and fail for each thing the extension can do wrong,
// saying what it was. They need the network, pnpm and Chromium, so they run only with
// FACTORY_TEST_TOOLCHAIN=1, as in plugin-ci's `extension` job, on Linux and Windows.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const RENDER = fileURLToPath(new URL('../../scripts/render-product.mjs', import.meta.url));
/** A stopped worker starts again for an event that it listens to. */
const WAKES = `chrome.runtime.onMessage.addListener(() => {});`;
const OTHER = 'https://other.example/x';
const DESIGN = fileURLToPath(new URL('../fixtures/design/', import.meta.url));
const BROWSERS = new URL('../../plugins/factory/scripts/browsers.mjs', import.meta.url);
const MEASURE_DESIGN = new URL('../../plugins/factory/scripts/measure-design.mjs', import.meta.url);
const CHECK_DESIGN = new URL('../../plugins/factory/scripts/check-design.mjs', import.meta.url);

/**
 * One way each to break the extension: code added to a file before the build, or a change to the built manifest.
 * @type {Record<string, { file?: string, code?: string, manifest?: Record<string, unknown>, flow?: string, edit?: (text: string) => string, says?: RegExp }>}
 */
const CHANGED = {
  // The ones that aren't broken.
  'nothing: its worker asks an approved site as it starts': {
    file: 'worker.ts',
    code: `void fetch('https://www.example.com/start').then((r) => { if (!r.ok) throw new Error('not ok'); });`,
    flow: 'begins',
  },
  'nothing: it takes a listener off again': {
    file: 'worker.ts',
    code: `const off = () => { throw new Error('still there'); };
chrome.storage.onChanged.addListener(off);
if (!chrome.storage.onChanged.hasListener(off)) throw new Error('not there');
chrome.storage.onChanged.removeListener(off);
if (chrome.storage.onChanged.hasListener(off)) throw new Error('not taken off');`,
    flow: 'settings',
  },
  'nothing: it only starts again': { file: 'worker.ts', code: WAKES, flow: 'restart' },
  'nothing: its settings page goes to the site in the same tab': {
    file: 'settings.ts',
    code: `setTimeout(() => { location.href = 'https://www.example.com/x'; }, 300);`,
    flow: 'leaves',
  },
  'nothing: its worker takes a while to start': {
    file: 'worker.ts',
    code: `${WAKES}\nfor (const until = Date.now() + 1200; Date.now() < until; );`,
    flow: 'restart',
  },
  'nothing: its worker and settings talk through a port': {
    file: 'worker.ts',
    code: `chrome.runtime.onConnect.addListener((port) => {
  const once = (message: unknown) => { port.onMessage.removeListener(once); port.postMessage(message); };
  port.onMessage.addListener(once);
});`,
    flow: 'port',
  },

  "a listener on a port's messages that throws": {
    file: 'worker.ts',
    code: `chrome.runtime.onConnect.addListener((port) => {
  port.onMessage.addListener((message) => { port.postMessage(message); throw new Error('broken port'); });
});`,
    flow: 'port',
    says: /the worker: uncaught Error: broken port/,
  },
  "a listener on a port's end that throws": {
    file: 'worker.ts',
    code: `chrome.runtime.onConnect.addListener((port) => {
  port.onMessage.addListener((message) => port.postMessage(message));
  port.onDisconnect.addListener(() => { throw new Error('broken end'); });
});`,
    flow: 'port',
    says: /the worker: uncaught Error: broken end/,
  },
  "a listener on the settings page's own port that throws": {
    file: 'settings.ts',
    code: `const line = chrome.runtime.connect();
line.onDisconnect.addListener(() => { void chrome.runtime.lastError; throw new Error('broken own port'); });`,
    flow: 'settings',
    says: /settings\.html: uncaught Error: broken own port/,
  },
  'a content script that asks a host with no sample': {
    file: 'content.ts',
    code: `fetch('${OTHER}').catch(() => {});`,
    says: /nothing answers GET https:\/\/other\.example\/x: add a sample for it/,
  },
  'a content script that sends a beacon': {
    file: 'content.ts',
    code: `navigator.sendBeacon('${OTHER}', 'x');`,
    says: /nothing answers POST https:\/\/other\.example\/x/,
  },
  'a content script that opens a WebSocket': {
    file: 'content.ts',
    code: `new WebSocket('wss://other.example/x').onerror = () => {};`,
    says: /nothing answers the WebSocket wss:\/\/other\.example\/x/,
  },
  'a worker that asks an approved site with no sample': {
    file: 'worker.ts',
    code: `fetch('https://www.example.com/api').catch(() => {});`,
    says: /nothing answers GET https:\/\/www\.example\.com\/api/,
  },
  'a worker that asks a host the policy stops': {
    file: 'worker.ts',
    code: `fetch('${OTHER}').catch(() => {});`,
    says: /the worker: the policy stopped https:\/\/other\.example\/x \(connect-src\)/,
  },
  'a worker that opens a WebSocket to an approved site': {
    file: 'worker.ts',
    code: `new WebSocket('wss://www.example.com/x').onerror = () => {};`,
    says: /the worker: the policy stopped wss:\/\/www\.example\.com\/x/,
  },
  'a settings page that asks a host the policy stops': {
    file: 'settings.ts',
    code: `fetch('${OTHER}').catch(() => {});`,
    flow: 'settings',
    says: /settings\.html: the policy stopped https:\/\/other\.example\/x \(connect-src\)/,
  },
  "an extension that doesn't load": {
    manifest: { manifest_version: 1 },
    says: /The extension didn't load: /,
  },
  "a worker without the factory's recorder": {
    edit: (text) => text.replaceAll('__factoryErrors', '__other'),
    says: /the worker: the factory's recorder isn't in it/,
  },
  'a worker that is stuck': {
    file: 'worker.ts',
    code: `setTimeout(() => { for (;;); }, 100);`,
    says: /the worker: it doesn't answer any more/,
  },
  'a worker that opens a tab at another host when it is installed': {
    file: 'worker.ts',
    code: `chrome.runtime.onInstalled.addListener(() => void chrome.tabs.create({ url: '${OTHER}' }));`,
    says: /nothing answers GET https:\/\/other\.example\/x/,
  },
  'a settings page that closes after the policy stopped it': {
    file: 'settings.ts',
    code: `setTimeout(() => void fetch('${OTHER}').catch(() => {}).then(() => window.close()), 300);`,
    flow: 'closes',
    says: /settings\.html: the policy stopped https:\/\/other\.example\/x/,
  },
  ...Object.fromEntries(
    ['worker', 'content', 'settings'].map((file) => [
      `a listener in ${file}.ts that throws`,
      {
        file: `${file}.ts`,
        code: `chrome.storage.onChanged.addListener(() => { throw new Error('broken listener'); });`,
        flow: 'settings',
        says: /broken listener/,
      },
    ]),
  ),
  'a callback in the worker that throws': {
    file: 'worker.ts',
    code: `chrome.storage.local.get(null, () => { throw new Error('broken callback'); });`,
    says: /the worker: uncaught Error: broken callback/,
  },
  'a callback in the content script that throws': {
    file: 'content.ts',
    code: `chrome.storage.local.get(null, () => { throw new Error('broken callback'); });`,
    says: /broken callback/,
  },
  'an error in the content script': {
    file: 'content.ts',
    code: `setTimeout(() => { throw new Error('broken in the page'); });`,
    says: /www\.example\.com\/: uncaught broken in the page/,
  },
  'a rejection in the content script': {
    file: 'content.ts',
    code: `void Promise.reject(new Error('refused in the page'));`,
    says: /www\.example\.com\/: uncaught refused in the page/,
  },
  'an error in the settings page': {
    file: 'settings.ts',
    code: `setTimeout(() => { throw new Error('broken settings'); });`,
    flow: 'settings',
    // From the page itself and from the recorder.
    says: /settings\.html: uncaught broken settings[^]*settings\.html: uncaught Error: broken settings|settings\.html: uncaught Error: broken settings[^]*settings\.html: uncaught broken settings/,
  },
  'a worker that throws while it starts': {
    file: 'worker.ts',
    code: `if (Date.now() > 0) throw new Error('broken at start');`,
    says: /the worker: uncaught Error: broken at start/,
  },
  'a worker that rejects while it starts': {
    file: 'worker.ts',
    code: `void Promise.reject(new Error('refused at start'));`,
    says: /the worker: unhandled rejection: Error: refused at start/,
  },
  'a worker that throws later': {
    file: 'worker.ts',
    code: `setTimeout(() => { throw new Error('broken later'); }, 200);`,
    says: /the worker: uncaught Error: broken later/,
  },
  'a worker that threw before it was restarted': {
    file: 'worker.ts',
    code: `${WAKES}
void chrome.storage.session.get('ran').then(async ({ ran }) => {
  await chrome.storage.session.set({ ran: true });
  if (!ran) setTimeout(() => { throw new Error('broken before the restart'); });
});`,
    flow: 'restart',
    says: /the worker: uncaught Error: broken before the restart/,
  },
  'a worker that throws only once it was restarted': {
    file: 'worker.ts',
    code: `${WAKES}
void chrome.storage.session.get('ran').then(async ({ ran }) => {
  await chrome.storage.session.set({ ran: true });
  if (ran) setTimeout(() => { throw new Error('broken after the restart'); });
});`,
    flow: 'restart',
    says: /the worker: uncaught Error: broken after the restart/,
  },
};

/** Flows for the cases above, beside the rendered ones. */
const FLOWS = {
  restart: `
test('works after the worker was stopped', async ({ extension }) => {
  const worker = extension.context.serviceWorkers()[0]!;
  await worker.evaluate(() => Object.assign(globalThis, { first: true }));
  await extension.restart();
  expect(await worker.evaluate(() => 'first' in globalThis)).toBe(false);
});
`,
  begins: `
test('answers what the worker asks as it starts', async ({ sample }) => {
  await sample('https://www.example.com/start', 'plain');
  expect(1).toBe(1);
});
`,
  leaves: `
test('goes from the settings to the site', async ({ extension, sample }) => {
  await sample('https://www.example.com/x', 'plain');
  const page = await extension.open('settings.html');
  await page.waitForURL('https://www.example.com/x');
});
`,
  port: `
test('talks through a port', async ({ extension }) => {
  const page = await extension.open('settings.html');
  const answer = await page.evaluate(
    () =>
      new Promise((done) => {
        const port = chrome.runtime.connect();
        port.onMessage.addListener((message) => {
          done(message);
          port.disconnect();
        });
        port.postMessage('hello');
      }),
  );
  expect(answer).toBe('hello');
});
`,
  closes: `
test('opens the settings', async ({ extension }) => {
  const page = await extension.open('settings.html');
  await page.waitForEvent('close');
});
`,
};

describe("an extension's flows", { skip: process.env.FACTORY_TEST_TOOLCHAIN !== '1' }, () => {
  let dir = '';
  /** @type {Map<string, Promise<{ status: number, out: string }>>} */
  const runs = new Map();
  const at = (/** @type {string} */ path) => join(dir, ...path.split('/'));

  /** @param {string} command */
  const run = (command) => {
    const r = spawnSync(command, {
      cwd: dir,
      shell: true,
      encoding: 'utf8',
      timeout: 300_000,
      env: { ...process.env, FACTORY_SHA: '' },
    });
    assert.equal(r.status, 0, `${command}\n${r.stdout}\n${r.stderr}`);
  };
  /** @param {string} name  a folder in built/ @param {string} flows */
  const flow = (name, flows) =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [
          at('apps/extension/node_modules/@playwright/test/cli.js'),
          ...['test', ...flows.split(' '), '--workers', '1', '--output', at(`results/${name}`)],
        ],
        {
          cwd: at('apps/extension'),
          env: { ...process.env, EXTENSION_DIR: at(`built/${name}`) },
          timeout: 120_000,
        },
        (error, stdout, stderr) =>
          resolve({
            status: error ? 1 : 0,
            out: stripVTControlCharacters(`${stdout}\n${stderr}`),
          }),
      );
    });

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'factory-flows-'));
    const rendered = spawnSync(process.execPath, [RENDER, 'extension', dir], { encoding: 'utf8' });
    assert.equal(rendered.status, 0, rendered.stderr);
    run('git init -q -b main');
    run('pnpm install --no-frozen-lockfile');
    const deps = process.platform === 'linux' && process.env.CI ? '--with-deps ' : '';
    run(`pnpm --filter ./apps/extension exec playwright install ${deps}--no-shell chromium`);
    for (const [name, text] of Object.entries(FLOWS))
      writeFileSync(
        at(`apps/extension/e2e/${name}.spec.ts`),
        `import { expect, test } from './factory/extension.ts';\n${text}`,
      );
    mkdirSync(at('built'));

    /** @type {{ name: string, id: string, flows: string }[]} */
    const queue = [{ name: 'whole', id: 'whole', flows: 'content settings' }];
    run('pnpm -s build');
    cpSync(at('apps/extension/dist'), at('built/whole'), { recursive: true });
    for (const [i, [name, { file, code, manifest, edit, flow: spec }]] of Object.entries(
      CHANGED,
    ).entries()) {
      const id = `broken-${i}`;
      if (file) {
        const path = at(`apps/extension/src/${file}`);
        const was = readFileSync(path, 'utf8');
        writeFileSync(path, `${was}\n${code}\n`);
        run('pnpm -s build');
        writeFileSync(path, was);
        cpSync(at('apps/extension/dist'), at(`built/${id}`), { recursive: true });
      } else {
        cpSync(at('built/whole'), at(`built/${id}`), { recursive: true });
        const path = at(`built/${id}/manifest.json`);
        const built = JSON.parse(readFileSync(path, 'utf8'));
        writeFileSync(path, JSON.stringify({ ...built, ...manifest }));
        const worker = at(`built/${id}/worker.js`);
        if (edit) writeFileSync(worker, edit(readFileSync(worker, 'utf8')));
      }
      queue.push({ name, id, flows: spec ?? 'content' });
    }
    // Three browsers at a time: each flow has its own, and a busy machine would make them slow. GitHub's
    // Windows machine is busy already, with the job's other files, and flows ran out of time there.
    const busy = process.platform === 'win32' && process.env.CI;
    const lanes = Array.from({ length: busy ? 1 : 3 }, () => Promise.resolve());
    queue.forEach(({ name, id, flows }, i) => {
      const lane = i % lanes.length;
      const result = lanes[lane].then(() => flow(id, flows));
      lanes[lane] = result.then(() => undefined);
      runs.set(name, result);
    });
    await Promise.all(lanes);
  });
  after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }));

  it('pass as rendered', async () => {
    const { status, out } = /** @type {any} */ (await runs.get('whole'));
    assert.equal(status, 0, out);
    assert.match(out, /2 passed/);
  });

  it('run by name through pnpm e2e, which fails for one that is not there', () => {
    const e2e = (/** @type {string} */ name) => {
      const env = { ...process.env, EXTENSION_DIR: at('built/whole') };
      const options = { cwd: dir, shell: true, env, timeout: 60_000 };
      const r = spawnSync(`pnpm e2e -- ${name}`, { ...options, encoding: 'utf8' });
      return { status: r.status, out: stripVTControlCharacters(`${r.stdout}\n${r.stderr}`) };
    };
    for (const name of [
      'settings',
      'apps/extension/e2e/settings.spec.ts',
      '--reporter=line e2e/settings',
    ]) {
      const one = e2e(name);
      assert.equal(one.status, 0, one.out);
      assert.match(one.out, /^ *1 passed/m, name);
    }
    // The folders above the flows have some of these names, and no flow does.
    for (const name of ['no-such-flow', 'factory-flows', 'extension', 'e2e']) {
      const none = e2e(name);
      assert.notEqual(none.status, 0, `${name}: ${none.out}`);
      assert.match(none.out, /no flow in apps\/extension\/e2e has/, name);
    }
    // With each of these Playwright itself passes, and runs nothing.
    for (const option of [
      ...['--list', '--help', '-h', '-xh', '--only-changed', '--shard=2/2', '--shard 2/2'],
      ...['--pass-with-no-tests', '--last-failed', '--repeat-each=0', '--ui', '--grep'],
    ]) {
      const none = e2e(`settings ${option}`);
      assert.notEqual(none.status, 0, `${option}: ${none.out}`);
      assert.match(none.out, /pnpm e2e doesn't take -/, option);
    }
    assert.notEqual(e2e('--grep nothing-has-this').status, 0);
    writeFileSync(
      at('apps/extension/part.config.ts'),
      "import base from './playwright.config.ts';\nexport default { ...base, shard: { current: 9, total: 9 } };\n",
    );
    const part = e2e('-c part.config.ts settings');
    rmSync(at('apps/extension/part.config.ts'));
    assert.equal(part.status, 0, part.out);
    assert.match(part.out, /^ *1 passed/m);
    const main = e2e('--grep @smoke');
    assert.equal(main.status, 0, main.out);
    assert.match(main.out, /passed/);
  });

  for (const [name, { says }] of Object.entries(CHANGED))
    it(says ? `fail for ${name}` : `pass for ${name}`, async () => {
      const { status, out } = /** @type {any} */ (await runs.get(name));
      assert.equal(status, says ? 1 : 0, out);
      assert.match(out, says ?? /1 passed/);
    });

  // Cycle 5, R1: the drawn screens' pictures, with the browser that's here already.
  it('has pictures made of its drawn screens', async () => {
    cpSync(DESIGN, at('spec/design'), { recursive: true });
    const check = (/** @type {string[]} */ ...args) => {
      const script = [fileURLToPath(CHECK_DESIGN), '--root', dir, ...args];
      const r = spawnSync(process.execPath, script, { encoding: 'utf8', timeout: 100_000 });
      assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    };
    check('--make');
    check();
    const picture = (/** @type {string} */ name) => readFileSync(at(`spec/design/${name}.png`));
    // A PNG says its width and height after its first 16 bytes.
    const size = (/** @type {string} */ name) => [16, 20].map((i) => picture(name).readUInt32BE(i));
    assert.equal(size('shortlist')[0], 720);
    // As high as what's in it, and not as a browser's window.
    assert.ok(size('shortlist')[1] > 200 && size('shortlist')[1] < 800, String(size('shortlist')));
    assert.deepEqual(size('panel'), [2560, 1600]);
    assert.notDeepEqual(picture('shortlist'), picture('shortlist.dark'));

    // What the check of the page would have refused.
    const page = 'spec/design/asks.html';
    const html = `<style>@import "a.css";</style><img src="${OTHER}"><script>new Image().src = '/ran'</script>`;
    writeFileSync(at(page), html);
    const { makePictures } = await import(CHECK_DESIGN.href);
    const make = (/** @type {string} */ name) =>
      makePictures(
        dir,
        [
          {
            ...{ page: `spec/design/${name}.html`, width: 300, height: 100, remove: [] },
            pictures: [{ file: `spec/design/${name}.png`, dark: false }],
          },
        ],
        'chromium',
      );
    const problems = await make('asks');
    assert.deepEqual(
      problems.map((/** @type {any} */ p) => /asked for (\S+)/.exec(p.problem)?.[1]).sort(),
      ['http://design.invalid/a.css', OTHER],
    );
    assert.ok(!existsSync(at('spec/design/asks.png')));

    // One that is too wide gets a picture of what the screen shows.
    writeFileSync(
      at('spec/design/wide.html'),
      '<p style="margin:0;width:900px;height:250px">x</p>',
    );
    assert.deepEqual(await make('wide'), []);
    assert.deepEqual(size('wide')[0], 600);
    assert.ok(size('wide')[1] >= 500, String(size('wide')));
  });

  // Cycle 5, R1.8: pictures of both kinds of loss and at other scales, read by the browser itself.
  it('has a rebuild measured against a PNG, a JPEG and a WebP', async () => {
    const folder = '.factory/design';
    mkdirSync(at(folder), { recursive: true });
    const row = (/** @type {number} */ i, /** @type {number} */ by) =>
      `<i style="top:${i * 40 + 10 + by}px;background:${i % 2 ? '#d1d5db' : '#111928'}"></i><b style="top:${i * 40 + 8 + by}px">Row</b>`;
    const html = (/** @type {number} */ moved) =>
      `<!doctype html><style>*{margin:0}i,b{position:absolute;left:16px}i{width:80px;height:20px;border-radius:4px}b{left:150px;color:#6b7280;font:16px/24px sans-serif}</style>${Array.from({ length: 10 }, (_, i) => row(i, i < moved ? 3 : 0)).join('')}`;
    const parts = Array.from({ length: 10 }, (_, i) => [
      { name: `bar ${i}`, box: [8, i * 40, 100, 40] },
      { name: `word ${i}`, box: [140, i * 40, 100, 40] },
    ]).flat();
    writeFileSync(at(`${folder}/parts.json`), JSON.stringify(parts));

    const { startChromium } = await import(BROWSERS.href);
    const browser = await startChromium(dir, 'chromium');
    try {
      const look = { viewport: { width: 300, height: 420 }, deviceScaleFactor: 3 };
      const page = await browser.newPage(look);
      await page.setContent(html(0));
      const png = await page.screenshot({ path: at(`${folder}/reference.png`) });
      await page.screenshot({ path: at(`${folder}/reference.jpg`), type: 'jpeg', quality: 60 });
      const webp = await page.evaluate(async (/** @type {string} */ base64) => {
        const { Image, document } = /** @type {any} */ (globalThis);
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [image.width, image.height];
        canvas.getContext('2d').drawImage(image, 0, 0);
        return canvas.toDataURL('image/webp', 0.6);
      }, png.toString('base64'));
      assert.match(webp, /^data:image\/webp/);
      writeFileSync(at(`${folder}/reference.webp`), Buffer.from(webp.split(',')[1], 'base64'));
    } finally {
      await browser.close();
    }

    /** The command that references/design.md gives. @param {string} name @param {number} moved */
    const shoot = (name, moved) => {
      writeFileSync(at(`${folder}/${name}.html`), html(moved));
      const r = spawnSync(
        process.execPath,
        [
          ...[fileURLToPath(BROWSERS), '--picture', `${folder}/${name}.html`],
          ...['--to', `${folder}/${name}.png`, '--size', '300x420'],
        ],
        { cwd: dir, encoding: 'utf8', timeout: 60_000 },
      );
      assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    };
    /** @param {string} reference @param {string} rebuild */
    const measure = (reference, rebuild) => {
      const r = spawnSync(
        process.execPath,
        [
          fileURLToPath(MEASURE_DESIGN),
          ...['--reference', `${folder}/${reference}`, '--reference-scale', '3'],
          ...['--rebuild', `${folder}/${rebuild}`, '--rebuild-scale', '2'],
          ...['--parts', `${folder}/parts.json`],
        ],
        { cwd: dir, encoding: 'utf8', timeout: 60_000 },
      );
      return { status: r.status, out: `${r.stdout}\n${r.stderr}`, json: r.stdout };
    };
    shoot('rebuild', 0);
    shoot('moved', 2);
    for (const kind of ['png', 'jpg', 'webp']) {
      const same = measure(`reference.${kind}`, 'rebuild.png');
      assert.equal(same.status, 0, `${kind}: ${same.out}`);
      assert.equal(JSON.parse(same.json).within, 20, `${kind}: ${same.out}`);
      // Two rows of two parts each: 16 of 20.
      const moved = measure(`reference.${kind}`, 'moved.png');
      assert.equal(moved.status, 1, `${kind}: ${moved.out}`);
      assert.equal(JSON.parse(moved.json).within, 16, `${kind}: ${moved.out}`);
    }
    const page = measure('reference.png', 'rebuild.html');
    assert.equal(page.status, 4, page.out);
    assert.match(page.out, /rebuild\.html can't be read/);
  });
});

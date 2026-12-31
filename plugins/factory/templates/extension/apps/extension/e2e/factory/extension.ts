// The fixture that every flow uses: Chromium with the built extension in it, and no way to the internet.
// After each flow it fails for anything that went wrong in the extension, whether or not the flow looked.
// Don't edit it: the release's evidence rests on it.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import {
  test as base,
  chromium,
  type BrowserContext,
  type Page,
  type Worker,
} from '@playwright/test';

export { expect } from '@playwright/test';

export interface Extension {
  id: string;
  context: BrowserContext;
  /** Opens one of the extension's own pages, such as `settings.html`. */
  open(path: string): Promise<Page>;
}

/** Answers one address, exactly as it's asked for, from a file in e2e/pages: `cars` is cars.html. */
export type Sample = (
  address: string,
  page: string,
  options?: { status?: number },
) => Promise<void>;

const APP = resolve(import.meta.dirname, '..', '..');
const DIST = resolve(process.env.EXTENSION_DIR || join(APP, 'dist'));
const PAGES = join(APP, 'e2e', 'pages');
const START = 15_000;
/** How long a flow's last errors get to arrive. */
const SETTLE = 300;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

const isOwn = (url: string) => url.startsWith('chrome-extension:');
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const bare = (address: string) => new URL(address).href.split('#')[0]!;

class Watch {
  closed = false;
  readonly answers = new Map<string, { file: string; status: number }>();
  readonly #problems = new Set<string>();

  problem(text: string): void {
    this.#problems.add(text);
  }

  get problems(): string[] {
    return [...this.#problems];
  }

  /**
   * Follows what the recorder keeps in a page, until that is left, or in the worker, until the browser closes.
   * Each call waits in there for the next error, so what a worker kept before it stopped is here already.
   * A worker that starts again is the same one to Playwright, with a new memory.
   */
  async follow(where: string, target: Worker | Page): Promise<void> {
    const restarts = !('goto' in target);
    let ended = false;
    target.on('close', () => (ended = true));
    let seen = 0;
    while (!ended && !this.closed) {
      let found: string[] | null;
      try {
        found = await (target as Page).evaluate(
          ([from, patience]) =>
            new Promise<string[] | null>((done) => {
              const start = Date.now();
              const look = () => {
                const errors = (globalThis as { __factoryErrors?: string[] }).__factoryErrors;
                if (errors && errors.length > from) done(errors.slice(from));
                // A worker that is just starting hasn't run it yet.
                else if (!errors && Date.now() - start > patience) done(null);
                else setTimeout(look, 20);
              };
              look();
            }),
          [seen, 2_000] as const,
        );
      } catch {
        if (!restarts) return;
        seen = 0;
        await wait(20);
        continue;
      }
      if (!found) return this.problem(`${where}: the factory's recorder isn't in it`);
      for (const text of found) this.problem(`${where}: ${text}`);
      seen += found.length;
    }
  }
}

const watches = new WeakMap<BrowserContext, Watch>();

/** Refuses everything that no sample answers. */
async function answer(context: BrowserContext, watch: Watch): Promise<void> {
  await context.route(
    (url) => /^(https?|ftp):$/.test(url.protocol),
    async (route) => {
      const request = route.request();
      const found = watch.answers.get(bare(request.url()));
      if (!found) {
        watch.problem(`nothing answers ${request.method()} ${request.url()}: add a sample for it`);
        return route.abort();
      }
      await route.fulfill({
        status: found.status,
        contentType: TYPES[extname(found.file)] ?? 'application/octet-stream',
        body: readFileSync(found.file),
      });
    },
  );
}

export const test = base.extend<{ extension: Extension; sample: Sample }>({
  // Playwright reads what a fixture needs from this pattern, so it has to be there.
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    if (!existsSync(join(DIST, 'manifest.json'))) {
      throw new Error(`There is no built extension in ${DIST}. Run pnpm build first.`);
    }
    const profile = mkdtempSync(join(tmpdir(), 'extension-flow-'));
    const watch = new Watch();
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      args: [
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        // A sample is answered before its name is looked up. Whatever gets past that finds no address.
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--no-proxy-server',
      ],
    });
    try {
      watches.set(context, watch);
      const follow = (worker: Worker) => {
        if (isOwn(worker.url())) void watch.follow('the worker', worker);
      };
      context.on('serviceworker', follow);
      context.serviceWorkers().forEach(follow);
      context.on('weberror', (error) => {
        const url = error.page()?.url() ?? 'a page';
        const { message } = error.error();
        watch.problem(`${url}: uncaught ${message}`);
      });
      const pages = (page: Page) => {
        page.on('domcontentloaded', () => {
          if (isOwn(page.url())) void watch.follow(page.url(), page);
        });
        // Not routeWebSocket: that replaces the page's WebSocket, and a content script has another one.
        page.on('websocket', (socket) => {
          watch.problem(`nothing answers the WebSocket ${socket.url()}`);
        });
      };
      context.on('page', pages);
      context.pages().forEach(pages);
      await answer(context, watch);

      await use(context);
      await wait(SETTLE);
    } finally {
      watch.closed = true;
      await context.close();
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    if (watch.problems.length) {
      throw new Error(`The extension did something wrong:\n- ${watch.problems.join('\n- ')}`);
    }
  },

  extension: [
    async ({ context }, use) => {
      const mine = () => context.serviceWorkers().find((worker) => isOwn(worker.url()));
      const worker =
        mine() ??
        (await context
          .waitForEvent('serviceworker', { predicate: (w) => isOwn(w.url()), timeout: START })
          .catch(() => mine()));
      if (!worker) {
        throw new Error(
          `The extension didn't load: Chromium started no service worker for ${DIST}. Its manifest or its worker is broken.`,
        );
      }
      const id = new URL(worker.url()).host;
      await use({
        id,
        context,
        async open(path) {
          const page = await context.newPage();
          await page.goto(`chrome-extension://${id}/${path}`);
          return page;
        },
      });
    },
    { auto: true },
  ],

  sample: async ({ context }, use) => {
    await use(async (address, page, { status = 200 } = {}) => {
      const file = join(PAGES, extname(page) ? page : `${page}.html`);
      if (!existsSync(file)) throw new Error(`There is no sample page ${file}`);
      watches.get(context)!.answers.set(bare(address), { file, status });
    });
  },
});

# Flows

Each `*.spec.ts` here is a flow: it loads the built extension into Chromium, opens a page at one of the site's real addresses and
checks what the extension does. Run them with `pnpm build && pnpm e2e`; `pnpm e2e -- settings` runs one, by its file's name, and
`pnpm e2e --grep @smoke` the main ones. The first time, get the
browser: `pnpm --filter ./apps/extension exec playwright install chromium`.

Nothing reaches the live site. `sample(address, page)` answers one address, with its query, from `pages/`. Any other request is refused and
fails the flow. So does an error that nobody caught, in a content script, a page of the extension or the worker, and a request that the
browser's policy stopped. To test a failure, answer with one, `sample(address, 'plain', { status: 500 })`, and check how the extension
handles it.

The worker never goes idle in a flow, and in a browser it does, after half a minute: what it kept in a variable is gone then. So call
`extension.restart()` in a flow for whatever it has to remember. A flow also ends soon after its last line: wait in it for work that starts later.

A worker that asks the site for something as it starts must handle a request that fails: before a release the extension is also started
with no network at all.

Import `test` and `expect` from `./factory/extension.ts`, never from `@playwright/test`. Don't change `factory/`.

## Sample pages

- Write them for the test, by hand: only the elements that the extension reads, with the names and structure they have on the site.
- Never save a page from the site. Its text, pictures and code aren't ours, and this repo is public.
- Make up what's in them. No real person's details, no account's page, no token or cookie.
- No scripts, styles or pictures from elsewhere: a request for one would fail the flow.

A site can change without telling anyone, and these still pass. Before each release, the owner tries the extension on the real site.

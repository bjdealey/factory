# Spec: factory self-improvement, cycle 4

## Objective

The factory can take an idea for a browser extension to a published, tested zip. Today it has nothing to
build, check or ship an extension with, and refuses the platform.

The contracts are in [interfaces.md](interfaces.md), under "Cycle 4". "The settings" are `.factory/product.json`.
"Sites" are the web addresses that an extension may run on or contact.

## What was measured (31 December 2026)

| Fact | How it is known |
| --- | --- |
| Playwright 1.66's own Chromium loads an unpacked Manifest V3 extension with no window (`channel: 'chromium'`), on Windows | run |
| A content script runs on a page that the test answers itself, at the real site's address, with nothing sent to that site | run |
| Playwright sees, and can refuse, every request that the page and the extension's service worker make | run |
| A `connect-src` in the manifest's policy stops the service worker from contacting any other host. Playwright then sees no request, but the worker gets a `securitypolicyviolation` event | run |
| **That policy, and the site's own, don't bind a content script:** its `fetch` and beacon to another host were sent, on a page whose policy allows none. Playwright saw both | run |
| A worker that throws while it starts looks healthy to Playwright. A few lines at its very start that record errors catch that, later errors, rejections and policy violations | run |
| Errors in a content script, thrown or rejected, reach Playwright as page errors | run |
| `https://*.example.com` in the policy doesn't cover `example.com`, though Chrome's pattern for the sites does | run |
| Without the `storage` permission there is no `chrome.storage` | run |
| With a `key` in the manifest, the extension keeps its ID when its folder moves. Chrome ties saved settings to the ID | run |
| `platformProblem` refuses unknown platforms by name, and most code asks only "is it mobile?" and takes the rest for a website | read |
| `merge-pr.mjs` already refuses a Build PR that changes the settings or `release.yml` | read |

Not tried: the same in a Linux CI job, in Edge, and in a cloud session, whose one Chromium comes through `browsers.mjs`.

## Requirements

### R1 An extension platform

1. `--platforms extension` makes a product with one Manifest V3 extension in `apps/extension` (TypeScript, built with
   Vite) and `packages/shared`. As rendered, it has a content script that shows the product's title on its sites, a
   service worker, and a settings page that saves one setting. It works in Chrome and Edge.
2. `pnpm factory:check`, `pnpm build`, `pnpm e2e` and `ci` pass on a fresh render, on Linux and Windows.
3. The render has no Railway, staging, server, database or Sentry in its files or its `CLAUDE.md`.
4. `new-repo.mjs` refuses `extension` together with any other platform, by name, before it creates anything.
5. `extension` is an area wherever `web` is: plan, issues, labels, findings. A high-risk extension issue gets the
   accessibility reviewer, and the call estimates count it.

### R2 The owner approves what it can reach

1. The sites and the browser permissions are settled in the interview and kept in the settings. Each site is an
   `https` address with a host. "Every site", such as `<all_urls>` or `https://*/*`, is refused, and so are the common shared endings on a
   short list, such as `https://*.co.uk/*` and `https://*.github.io/*`. The interview says what any `*.` pattern covers. It also says that a path
   limits only where the extension's script runs: its service worker can read the whole host, as the signed-in user.
2. The build writes the manifest's sites, permissions, version, ID key and content security policy from the settings and
   `package.json`. The source has no manifest of its own that could disagree.
3. `check-package.mjs` reads a built folder and fails, naming each problem, unless its manifest has exactly the approved
   sites, permissions, key, version and policy; every file it names is there; and no page or script loads code from
   the network. It also fails if the content script makes a network call of its own: only the service worker may, where the policy is enforced. It
   runs in `ci`, before Verify, and on the zip itself in the release.
4. The policy lets the settings page and the service worker contact only the approved sites, and send no form anywhere. No policy binds a content
   script. The check in point 3 finds an ordinary network call there, and the flows in R3 refuse any other request. Code written to hide one, or
   an element or a link that it adds to the page on a path that no flow takes, is left to the reviews. The spec PR says so.
5. Build can't change the settings or what decides this check. Every spec PR for an extension, the first included, lists all its sites and
   permissions in its first lines, with the new ones marked. The release PR, and the notes of every release, a hotfix's too, list what was added
   since the last release.

### R3 Checking an extension without a staging address

1. A flow is a Playwright spec in `apps/extension/e2e/` that loads the built extension into Chromium and opens sample
   pages (`pages/` beside it) at the site's real address. The test answers every request itself. A request with no
   sample answer is refused and fails the flow, and so does one that the policy stopped. A flow never touches the live site.
2. A sample page is a short page written for the test, with only the structure that the extension reads. It is never a copy of the
   site's page, and holds no personal data: the repo is public.
3. A flow also fails on an uncaught error in the extension's pages, its content script or its service worker, also while the worker starts. For that,
   the build puts a recorder at the start of the worker. It ships with the extension, keeps the errors in memory and sends nothing.
4. `ci` runs every flow on every PR and on `develop`, and keeps the built extension of `develop` as an artifact, so that
   the owner can try it on the live site before merging the release PR. No check depends on the artifact.
5. `preview-extension.mjs --sha` builds that commit in a folder of its own, runs `check-package.mjs` on it, starts
   Chromium with it, and says whether it's ready. A build that fails, a missing browser, or a build of
   another commit is not ready.
6. Verify asks this in place of staging, and its six checks stay. End to end runs every flow against that folder. The browser sweep opens
   each key screen in the spec, on its sample page, and looks for errors and refused requests. Observability checks
   that a failure is shown to the user, and never hidden, since nothing is reported anywhere. It also checks that this version reads
   settings saved by the last one, and that the last one still works with settings saved by this one.
7. Verify doesn't ask for Sentry. It always warns in the release PR that the live site wasn't tested, with how to try the build: in a browser
   profile of its own, since it has the same ID as the installed version and would share its settings, and in Edge too.
8. Build PRs can't change what this evidence rests on: the build script and its recorder, `check-package.mjs`, the zip script, the flows' configuration and
   the file that loads the extension for them. A flow that goes round that file is refused. Flows count as tests, as they do today.
9. Verify for websites and mobile apps is unchanged.

### R4 Releasing on GitHub

1. Merging the release PR builds the merge commit, zips it, unpacks that zip, and runs `check-package.mjs` and the `@smoke`
   flows on what was unpacked. Only then does it tag `v<version>` and publish the GitHub Release, with the zip and its
   SHA-256 checksum. The release appears with its files or not at all.
2. The zip holds one folder, named after the product, with no version in the name. The release notes start with how to install it, and how to
   update: replace the old folder with the new one, then choose Reload. Saved settings survive an update, because the ID doesn't change.
3. If anything fails, there is no tag and no release, and an issue labelled `bug` says which step failed. Nobody's installed
   version is affected. Running the workflow again is safe, including after a release that was only half made.
4. There is no rollback to run. Every earlier version stays on the Releases page, and the issue and the release PR
   say to install the previous one. Neither claims that anything was rolled back.
5. The release needs no secret. It keeps the `production` environment, limited to `main`, as every product has.
6. Merging a spec PR starts no release, also when it changes the settings.
7. The release PR's first line says that merging publishes the zip on GitHub, and that no one's browser updates by itself.

### R5 The rest of the pipeline knows the platform

1. The interview offers it, and settles the sites and the permissions, one question each. `storage` is always among the permissions. The interfaces step
   covers what the extension stores, and compares what the spec needs with what `check-package.mjs` allows, before Gate 1. It says before the owner
   chooses it that updates are by hand and that there's no store.
2. The product checklist for an extension has only the steps that it needs: no Railway, Sentry, Expo or store.
3. `/factory:status`, `/factory:resume`, the release watch and the release PR never mention staging, production, testers or a
   store for an extension.
4. A new extension can start in a cloud session, in a repo with only a README, as other products can. In a repo with
   code, `extension` is refused before anything changes, and the reason is given.
5. Operate works from GitHub issues alone: a failed release, as today. The render leaves the Sentry poller out, and
   nothing in its instructions looks for Sentry. Its hotfix is still a draft PR into `main`.

### R6 Shipping

1. The version is 0.13.0. The guard doesn't change, so neither does its version. The README covers extensions.
2. No text still says that the factory makes only websites and apps.

## Tech stack

Plain Node.js 22 or later with `node:test`, no runtime dependencies. The extension template: Manifest V3, TypeScript,
Vite, Vitest with jsdom, and Playwright, in the versions that the web template pins. No interface library: a
product adds one if its spec calls for it.

## Commands

    npm ci
    npm test
    npm run lint
    npm run typecheck
    npm run workflows          copies shared code into the workflow scripts
    claude plugin validate plugins/factory

## Testing strategy

- Each requirement gets a test that fails on today's code and passes after the change.
- This repo's CI renders an extension, installs it, and runs its `factory:check`, `build` and `e2e` on Linux and
  Windows. That proves R1, R2.2 to R2.4 and R3.1 to R3.3 in a real browser, with no other repo and no account.
- `check-package.mjs` is tested on built folders that are each wrong in one way.
- The release job's scripts run in tests from commit to zip, with a stand-in for `gh`, through every outcome in R4.
- Existing tests change only where a requirement changes what they assert, and the commit says which.

## Boundaries

- **Always:** fail closed when a build, a manifest or a run can't be read.
- **Ask first:** any change to the guard. None is planned.
- **Never:** merge into `main`, upload to a store, copy a real site's page into a repo, or open the live site from a test.

## Success criteria

1. A fresh extension render passes `factory:check`, `build` and every flow in this repo's CI, on Linux and Windows.
2. A built folder with an extra site, an extra permission, a changed key, a wrong version, a looser policy, a missing file, a network
   call in the content script or code from the network fails `check-package.mjs`, each by name, in tests.
3. A flow fails when the extension contacts a host that isn't answered, throws in its service worker, also at its start, or doesn't load.
4. A failing `@smoke` flow in the release leaves no tag and no release, and the issue names the step. A second run
   after a half-made release publishes one release, with the right zip.
5. The release run by the tests publishes a zip whose unpacked files are the ones that were tested.
6. A web product and a mobile product render byte for byte as before, except `labels.json` (`area:extension`).
7. `npm test`, lint, typecheck, `claude plugin validate` and the skill evals pass, on Linux and Windows where they run today.

**Not proved before release:** a real release on GitHub from a real product, a whole Define for an extension, the
extension in Edge, and Verify in a cloud session. The first extension tries them.

## How the pipeline applies to this repo

As in cycles 1 to 3: this repo has no ledger, `develop` or staging. Work happens on one branch, one commit per
issue, each reviewed before the next. `npm test`, lint and typecheck stand in for `factory:check`, and CI plus the
criteria above for Verify. One PR into `main` is Gate 2.

## Out of scope (deferred)

- **The Chrome Web Store and Edge Add-ons**, and automatic updates, which need them.
- **Firefox and Safari.**
- **A website or API beside an extension**, and adding a platform to a live product.
- **Converting a repo that has code.**
- **Error reporting.** An extension sees the pages its user visits, so this needs a design of its own.
- **Noticing that the live site has changed.** The owner sees it when the extension stops working.
- **Desktop.**

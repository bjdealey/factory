# Verify's checks

`workflows/verify.js` runs these in parallel against the staging deployment of `develop` HEAD.
Each returns findings in the shape of `schemas/verify-findings.schema.json`:
`{blocking, warnings, evidence}`. A check whose agent dies is asked once more; if it dies again,
the run is incomplete and Verify blocks rather than release unchecked.

| Check                                                          | Agent (model)                 | Skills                                                                                                                               | What blocks the release                                                                                                   |
| -------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `e2e`                                                          | `factory:tester` (Sonnet)     | `factory:webapp-testing`                                                                                                             | Any failure of the full Playwright suite run against staging (`E2E_BASE_URL=<staging> pnpm e2e`)                          |
| `browser-sweep`                                                | `factory:tester` (Sonnet)     | Playwright capture by default; `agent-skills:browser-testing-with-devtools` when the repo's `.mcp.json` configures `chrome-devtools` | A console error or failed request on a key page in `spec/SPEC.md`; LCP over the `CONSTRAINTS.md` budget                   |
| `observability`                                                | `factory:tester` (Haiku)      | `agent-skills:observability-and-instrumentation`                                                                                     | A feature in this release whose errors aren't reported                                                                    |
| `migrations` (only when migrations changed since the last tag) | `factory:release-lead` (Opus) | `agent-skills:deprecation-and-migration`                                                                                             | A migration that isn't expand/contract, so rolling back wouldn't be safe                                                  |
| `security-performance`                                         | `factory:release-lead` (Opus) | `agent-skills:security-and-hardening`, `agent-skills:performance-optimization`, `pnpm audit --prod`                                  | A high or critical vulnerability; a `CONSTRAINTS.md` budget exceeded                                                      |
| `docs`                                                         | `factory:tester` (Haiku)      | `agent-skills:documentation-and-adrs`                                                                                                | README run instructions that don't work; an ADR the code contradicts                                                      |

## A mobile product

There is no staging. GitHub built the app from `develop` HEAD and ran its flows on an emulator and a
simulator (`mobile-preview.yml`); `preview-mobile.mjs` read that run's log, and the workflow gets it as
`preview: {url, flows}` with `platform: "mobile"`. The checks keep their agents and models. Two differ
in kind, and the others leave out what needs a deployment or a phone:

| Check          | What it reads                                                | What blocks the release                                                                                      |
| -------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `e2e`          | the run's flows, and the files in `apps/mobile/.maestro/`     | A flow that failed, or a smoke flow missing from the run                                                     |
| `screen-sweep` | the screens the flows opened, and those in `spec/SPEC.md`     | A key screen in the spec that no flow opened; a flow that logged an uncaught error. Replaces `browser-sweep` |

`verify-plan.mjs` blocks before the checks when the run failed, tested another commit or can't be read.
It never blocks on Sentry for a mobile product, but warns in the release PR that no test error was sent.

## A browser extension

Nothing is deployed. `preview-extension.mjs` builds `develop` HEAD in a folder of its own, checks the package and starts it in Chromium, and
the workflow gets that folder as `preview: {path, dist}` with `platform: "extension"`. All six checks keep their names, agents and
models, and `migrations` never has anything to do. These differ:

| Check | What it does | What blocks the release |
| --- | --- | --- |
| `e2e` | runs every flow in `apps/extension/e2e/` against the built extension (`EXTENSION_DIR=<dist> node apps/extension/scripts/e2e.mjs`) | Any failing flow |
| `browser-sweep` | opens each key screen in `spec/SPEC.md`, on its sample page or as the extension's own page | An error or a refused request; a key screen on the site without a sample page |
| `observability` | reads the code, since nothing reports an error anywhere | A failure hidden from the user; after the first release, settings saved by the last version that this one can't read, or the other way round |
| `security-performance` | as above | Also a hidden request in a content script, as [review-panel.md](../../build/references/review-panel.md) lists them |

`verify-plan.mjs` blocks before the checks when that build isn't ready. It always adds a warning for the release PR: the live site wasn't
tested, and how the user can try `develop`'s build on it, and in Edge.

## A product with drawn screens

When `develop` has `spec/design/`, `verify-plan.mjs` copies it to a folder under `.factory/design/copy/`, without the fonts in its pages, and gives the workflow `design: {folder, screens}`. A design
that can't be read blocks there, before the checks. `browser-sweep` (`screen-sweep` for a mobile app) then also compares each built screen with its
picture, in each drawn state:

- **What blocks:** an element or a state that is missing, elements in another order, text that is cut off or overlaps, and a screen without styles.
  Everything else about the look is a warning. What differs because the pictures' data is made up isn't a finding.
- **States:** the evidence names those that were compared, and each one that wasn't, with why. That doesn't block, but the release PR says it under "Read before merging".
- **A mobile app** is compared by the screenshots that its preview run kept, as the artifacts `preview-android` and `preview-ios`: `app-pictures.mjs`
  downloads them. When it can't, as may happen in a cloud session, a warning says so. **An extension** is compared by pictures of its built screens in Chromium.

Without `spec/design/` nothing is compared, and the checks are as above.

## Weighing findings

- **Blocking, `fixBy: "build"`:** a code change fixes it. It becomes a `found-in-verify` issue
  ([fix-loop.md](fix-loop.md)).
- **Blocking, `fixBy: "you"`:** only the user can fix it, such as a Railway setting.
  Verify blocks with the finding's `fix` as the action.
- **Warnings** never block. Every one is listed in the dossier, with those `verify-plan.mjs`
  found before the checks started.
- **Evidence** is what was run and seen, with links. It goes in the dossier's Evidence section.

Nothing a check reports may contain a secret, personal data, or the text of a Sentry event: the
issues and the release PR are public.

## After the checks pass

The release lead runs `scripts/release-version.mjs --write` on a `chore/version-<x>` branch and opens
a PR into `develop`. The Verify session merges it with `scripts/merge-bump.mjs` once its checks pass
(T36: auto mode refused the agent's own merge): `package.json` and `CHANGELOG.md` carry the
version `release.yml` will tag. If that PR can't merge, Verify blocks instead of opening the
release PR.

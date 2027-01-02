# Review panel by risk

Each issue's `risk:` label (set by the planner with the
[risk rubric](../../start/references/risk-rubric.md)) decides who reviews its PR. Reviewers run
in parallel; each is the `factory:reviewer` agent with its model set per call.

| Risk | Reviewers (model: skills) |
| --- | --- |
| low | Sonnet: `agent-skills:code-review-and-quality`, `agent-skills:code-simplification` |
| medium | the low reviewer, plus Sonnet: `agent-skills:security-and-hardening` |
| high | **Opus lead**: `agent-skills:code-review-and-quality`, `agent-skills:constraint-driven-development`; Sonnet: `agent-skills:security-and-hardening`; Sonnet: `agent-skills:performance-optimization`; plus Sonnet: `agent-skills:accessibility-engineering` for `area:web`, `area:mobile` and `area:extension` issues |

An issue without a valid risk label is reviewed as high.

## The constraint check

Every reviewer runs `node "<plugin>/scripts/constraint-check.mjs" --pr <n>` first, and the fixer runs
it again just before merging. Each finding is **blocking**:

| Rule | What it catches |
| --- | --- |
| `suppression` | an added `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error` or `eslint-disable` |
| `skipped-test` | `.skip`, `.only`, `.todo`, `.failing`, `xit`, `fit`, `fdescribe`, `test.fixme` or `skip: true`, or a mobile flow losing its tag `smoke` |
| `removed-assertion` | a test or a mobile flow losing more assertions than it gains, or a flow's assertion moved into another step |
| `deleted-test` | a deleted test file, one moved to where it no longer runs, or one losing more tests than it gains |
| `stub` | "not implemented", a TODO to implement, or a stub left in source |
| `lowered-threshold` | a coverage or other threshold lowered or removed, or a warning limit raised |
| `protected-path` | any change to `.claude/`, `.factory/hooks/`, `.github/workflows/release*.yml`, `.github/workflows/sentry-issues.yml`, `.github/workflows/mobile-preview.yml`, `apps/mobile/scripts/preview-report.*`, `apps/mobile/src/factory/`, in `apps/extension/` the folders `src/factory/` and `e2e/factory/`, `playwright.config.*`, `tsconfig*.json` and the scripts `build`, `check-package`, `e2e` and `zip`, `.factory/product.json`, `eas.json`, `spec/` or `CONSTRAINTS.md` |
| `flow-bypass` | an extension's flow, or a file beside it, that goes round `e2e/factory/extension.ts`: it imports Playwright itself, lets a request through, answers one itself or replaces a part of the fixture |

`removed-assertion` and `deleted-test` have one exception: the tests that the merged approval lists for the PR's issue, which are in
the issue's body under "Tests it removes". The PR must close exactly that issue, and its branch must be named for it. For a listed
test, which must be in the file exactly once, no other test in that file may lose its declaration or an assertion: the check reads the
file as it was before the PR. Every other rule stays. When nothing may be removed, `note` in the answer says why.

## An extension's network

The package check and the flows find an ordinary request in an extension's content script. They can't find one written to be
hidden, or one that only happens on a path that no flow takes. So for a PR that changes `apps/extension/src/`, every reviewer also
looks for these. Each is **blocking**:

- a network call in a content script under another name, such as one built from strings or reached through `window[...]`;
- an element that a content script adds to the page and that loads something from an address, such as an image, a frame, a style or a script;
- a link or a form that it adds, or changes, and that carries what the extension knows to another address;
- a request from the service worker or a page with more in it than the feature needs.

## Weighing findings

- **Blocking:** an acceptance criterion not met; a bug; a security, data-loss or accessibility
  problem; a test that doesn't test what it claims; work outside the issue's scope; anything the
  constraint check found.
- **Nit:** style, naming and small improvements. Nits never block a merge.

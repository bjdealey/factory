# Implementation Plan: factory self-improvement, cycle 4

Source spec: [spec/SPEC.md](../spec/SPEC.md), with "Cycle 4: extensions" in [interfaces.md](../spec/interfaces.md)
(from "Settings for an extension" on), [CONSTRAINTS.md](../CONSTRAINTS.md) and the [ADRs](../docs/adr/) 11 to 13.
Tasks are tracked as GitHub issues; the list below is their order. The plan itself is
[plan.json](../spec/cycles/cycle-4/plan.json).

## Overview

Twenty issues let the factory take an idea for a browser extension to a zip on GitHub Releases, tested as it
is published. They ship as 0.13.0. They are built one at a time on one branch, one commit each. Every commit
leaves `npm test`, `npm run lint` and `npm run typecheck` green, with generated workflow code up to date
(`npm run workflows`).

The estimate is 163 agent calls, 25.9% of a week, against the 30% cap. 26 calls are left, so there is room for
an issue that has to be split.

## Architecture decisions

- The extension and its flows come first, because everything else rests on them: a render that passes its own
  checks, then its flows in a real Chromium in this repo's CI, on Linux and Windows
  ([ADR 13](../docs/adr/0013-extension-tested-on-sample-pages.md)).
- `templates/extension/` goes on top of `templates/common/` and replaces or leaves out what differs. The common files
  change only by `area:extension` in `labels.json`, as success criterion 6 allows.
- `templates/operate-extension/` goes on top of `templates/operate/` in the same way, and leaves the Sentry
  poller out. So web's and mobile's Operate files can't change by accident.
- One function in `lib/templates.mjs` says which template folders a platform has. Creating, adopting, adding
  Operate and this repo's CI all use it.
- The settings are read and checked only in `lib/product.mjs`. In the product, the build writes the manifest
  from them and `check-package.mjs` compares the result with them
  ([ADR 12](../docs/adr/0012-extension-access-in-settings.md)).
- `ci`, the preview and the release run the protected scripts by their path. A script in `package.json`, which
  Build may change, never stands between them.
- One comparison of two versions of the settings gives the new sites and permissions, for the spec PR and the release
  PR. The release's notes are made in the product, which can't use the plugin's code, and tests give both the same cases.
- The release tests the unpacked zip, and only then makes a draft that it publishes in one step
  ([ADR 11](../docs/adr/0011-extension-on-github-releases.md)). It is built in two issues, as mobile's was: the
  release that works, then the one that fails.
- An extension is a product of its own, as a mobile app is.

## Task list

### Phase 1: The extension runs (R1.1 to R1.3, R2.2 to R2.4, R3.1 to R3.4)

1. `extension-app` (high)
2. `extension-flows` (high), after 1
3. `check-package` (high), after 1

**Checkpoint 1, done by the main session itself:** step M1 below, after issue 2. Don't start issue 3 until it passes.

### Phase 2: What the owner approves, and what proves it (R1.4, R2.1, R2.5, R3.5, R3.8)

4. `extension-settings` (high), after 1
5. `extension-evidence` (high), after 2, 3 and 4
6. `preview-extension` (high), after 2, 3 and 4

**Checkpoint 2:** success criteria 2 and 3 hold in tests. Every existing case of the constraint check keeps its result.

### Phase 3: Release on GitHub (R4)

7. `extension-release` (high), after 2, 3 and 4
8. `extension-release-failure` (high), after 7

**Checkpoint 3:** success criteria 4 and 5 hold in tests. The main session reads the rendered `release.yml` once more
against R4.1 and R4.3: nothing is public before the unpacked zip has passed.

### Phase 4: Build and Verify (R1.5, R3.6, R3.7, R3.9)

9. `extension-issues` (medium), after 4
10. `extension-review` (medium), after 5 and 9
11. `extension-verify-checks` (medium), after 6 and 9
12. `extension-verify-plan` (high), after 11

**Checkpoint 4:** success criterion 6 holds, and Verify's existing tests for web and mobile pass unchanged.

### Phase 5: The rest of the pipeline (R2.5, R4.4, R4.7, R5)

13. `ship-extension` (medium), after 6 and 8
14. `extension-operate` (medium), after 4 and 8
15. `extension-checklist` (medium), after 14
16. `extension-access` (high), after 4
17. `release-pr-extension` (medium), after 12, 13 and 16
18. `extension-adopt` (high), after 4 and 14
19. `extension-define` (medium), after 9, 15, 16 and 18

**Checkpoint 5:** the skill evals pass. The main session follows `/factory:start` for an extension on paper, once on a
computer and once in a cloud session, and finds no step that asks for a server, an account or a store.

### Phase 6: Ship (R6)

20. `release-0-13-0` (medium), after 10, 17 and 19

**Checkpoint, before Gate 2:** every success criterion holds, CI and the evals pass on the PR, and the PR
says what the spec lists as not proved before release.

## Main session steps

**M1, the first half of success criterion 1.** After issue 2, push the branch and open the build's PR as a
draft, since plugin-ci runs on PRs:

- The rendered extension passes `factory:check`, `pnpm build` and every flow, on Linux and on Windows.
- Each broken extension fails its flow for the reason that the test expects, on both.
- Note how long the job takes on Windows, and set its limit from that.

Record the result on issue 2. Headless Chromium with an extension was measured on Windows only. If Linux can't be made
to pass, stop and tell the owner before building on it.

**The toolchain tests.** An issue's Verify command runs on any machine, and leaves out the tests that need pnpm, the
network and a browser. For issues 1 to 8, 14 and 18 the main session runs the same command with `FACTORY_TEST_TOOLCHAIN=1`
set as well, and plugin-ci always does.

## Requirements and their issues

| Requirement | Issues |
| --- | --- |
| R1 | 1 (R1.1 to R1.3), 2 (R1.2), 4 (R1.4), 9, 10 and 11 (R1.5), 14 (R1.3) |
| R2 | 4 (R2.1), 1 (R2.2), 3 (R2.3), 1, 2 and 16 (R2.4), 5, 7, 16 and 17 (R2.5), 19 (R2.1's interview) |
| R3 | 2 (R3.1 to R3.4), 3 (R3.4), 6 (R3.5), 11 (R3.6, R3.9), 12 (R3.6, R3.7, R3.9), 5 (R3.8) |
| R4 | 7 (R4.1, R4.2, R4.5, R4.6), 8 (R4.3, R4.4), 17 (R4.4, R4.7) |
| R5 | 19 (R5.1, R5.4), 15 (R5.2), 8, 12 and 17 (R5.3), 18 (R5.4), 14 (R5.5) |
| R6 | 20 |

## Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| An extension doesn't load in Chromium on GitHub's Linux machines | High | Issue 2, then M1, before anything rests on it |
| An extension reaches more than the owner approved | High | The build writes the access from the settings, `check-package.mjs` compares the result in `ci`, the preview and the release, and Build can't change either |
| Code in a content script hides a request | High | The check finds ordinary calls and the flows refuse any they see. The reviewers look for the rest, and the spec PR says that no check proves it |
| The published zip isn't the tested one | High | The release tests what it unpacked from the zip, then reads the uploaded files back and compares them |
| A half-made release leaves a tag, or a second release | High | Issue 8 fails each step once and runs again. The tag is made only by publishing |
| `browsers.mjs --channel` works in tests but not in a cloud session | Medium | A stand-in for the cloud's one Chromium in tests. The spec lists it as not proved, and a missing browser is not ready, never ready |
| A change to a shared file reaches websites or apps | High | Both renders are compared with those of 0.11.3 and 0.12.1 from issue 1 on, and Verify's prompts from issue 11 on |
| The preview deletes something of the user's | High | It removes only worktrees that git lists under `.factory/preview/`, and a test has others beside them |
| The same flows behave differently on Windows and Linux | Medium | Both run in plugin-ci from issue 2 on, and the zip's bytes are compared |
| `templates/extension/` and `lib/product.mjs` change in several issues | Medium | One at a time, in order, each with its own tests |
| The PR's `version` check stays red until issue 20 | Low | Expected. The other plugin-ci jobs must pass after each commit |

## Assumptions

- **Twenty issues, not 12 to 16.** The limit of five likely files keeps apart what shares no files, such as the
  contract, the checklist and Operate. Nothing was split to fill the budget.
- **A small command, `extension-access.mjs`, prints the spec PR's list** of sites and permissions. interfaces.md doesn't
  name one. By hand, a line or a mark could be missed.
- **"New" means since the last release tag**, in the spec PR as in the release PR and the notes. Before the first
  release, everything is new.
- **The render's Operate files are a folder of their own**, `templates/operate-extension/`, and the extension has its own
  `labels.json` without the label `sentry` and the word staging. R1.3 allows neither in its files.
- **The check of settings saved by another version belongs to observability**, as the doubt review's D14 says. In the first
  release there is nothing to compare, so it's left out there.
- **The migrations check stays as it is.** An extension has no migrations, so it doesn't run, as for a site without any.
- **The machine check asks for no Railway or Sentry account once the platform is known to be an extension.** The
  spec asks this only of the product checklist, but the intent is that there's no server to set up.
- **`extension` needs no change to the guard.** If an issue seems to need one, stop and ask the owner.
- **`ci.yml` itself isn't protected**, as for the other platforms. The preview and the release run the same checks
  themselves, so a Build PR that took one out of `ci` would still be stopped.
- **The mobile render is compared with 0.12.1's** through a new list of digests, made in issue 1 before anything changes.
- **The issue form doesn't change.** It has no field for areas; the label is what carries it.
- **A folder in an issue's likely files** stands for one thing: a template, a test folder, the evals, or a skill
  with its references.
- **Area labels** are for product repos. Every issue here has `shared`.
- **Existing tests outside an issue's likely files** may need a line where the requirement changes what
  they assert. The commit says which.
- **Risk:** what decides a gate, a merge, a release, an extension's access or the owner's files is high. Contracts, the
  checklist and skill text are medium by the rubric.

## Open questions

None that stop the build. M1 answers whether the flows run on Linux. Only the first extension can show a real release on
GitHub, a whole Define, the extension in Edge, and Verify in a cloud session.

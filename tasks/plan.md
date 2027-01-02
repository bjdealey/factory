# Implementation Plan: factory self-improvement, cycle 5

Source spec: [spec/SPEC.md](../spec/SPEC.md), with "Cycle 5" in [interfaces.md](../spec/interfaces.md),
[CONSTRAINTS.md](../CONSTRAINTS.md) and the [ADRs](../docs/adr/) 14 to 17.
Tasks are tracked as GitHub issues; the list below is their order, by key until the issues exist. The plan itself is
[plan.json](../spec/cycles/cycle-5/plan.json).

## Overview

Twenty-four issues take the owner out of most of what lies between the spec PR and the release PR. They ship as 0.14.0. They are
built one at a time on one branch, one commit each. Every commit leaves `npm test`, `npm run lint` and `npm run typecheck`
green, with generated workflow code up to date (`npm run workflows`).

The estimate is 183 agent calls, 29% of a week, against the 30% cap. Six calls are left, so there is room for one medium issue that has to be split. The complete plan had 31 issues and 35%, so the
rest is the next cycle: [docs/next-cycle.md](../docs/next-cycle.md).

## Architecture decisions

- What the owner approves comes first: a plan that Build can carry out, and the tests that it may remove
  ([ADR 17](../docs/adr/0017-approved-removals.md)). Define's new steps and Build's checks both rest on that format.
- One function finds the approved removals of a PR, in `lib/removals.mjs`. The reviewers' check and the merge both use it, so they
  can't disagree.
- A page's digest doesn't depend on line endings, and pages are formatted before their pictures are made. Otherwise
  the product's own formatter, or a checkout on Windows, would make every picture old
  ([ADR 14](../docs/adr/0014-screens-before-gate-1.md)).
- What a release PR's state is, and making it a draft, are in `lib/release-pr.mjs`. Every script that merges or files something uses that.
  The command that marks it ready comes before the one that opens it as a draft, so no commit leaves a PR that can't get ready
  ([ADR 15](../docs/adr/0015-draft-until-ready.md)).
- Claims are in `lib/claims.mjs`, and only `ledger.mjs` and `merge-pr.mjs` use them. They come before the longer fix loop, though they
  are R7, because what a Verify used is read from them ([ADR 16](../docs/adr/0016-one-claim-per-product.md)).
- The scripts decide, and the skills only follow. So skill text comes after the script that it describes, and the unattended
  skills are changed once more at the end of phase 5, when every script is there.
- A new label is made by the session that needs it. `labels.json` doesn't change, so neither do the rendered templates.
- Nothing in `plugins/factory/guard/` changes, and neither do this repo's workflows.

## Task list

### Phase 1: Build can finish what was approved (R4.1 to R4.3)

1. `plan-check` (medium)
2. `approved-removals` (high), after 1
3. `allowed-removals` (high), after 2

**Checkpoint 1:** success criteria 1 and 2 hold in tests. Every existing case of the constraint check keeps its result.

### Phase 2: The owner approves how it looks (R1, R2.1)

4. `check-design` (medium)
5. `define-interview` (medium)
6. `define-screens` (medium), after 1, 4 and 5
7. `compare-screens` (medium), after 1 and 4

**Checkpoint 2, done by the main session itself:** step M1 below, after issue 4. Don't start issue 6 until it passes.

### Phase 3: Setup before Gate 1 (R2.2, R2.3, R3)

8. `setup-next` (medium)
9. `setup-record` (high), after 8
10. `define-setup` (medium), after 6 and 9

**Checkpoint 3:** success criterion 6 holds in the evals. The main session follows `/factory:start` on paper for a website, an app
and an extension, on a computer and in a cloud session, and finds no setup step that could be done but is left for later.

### Phase 4: A release PR that can be merged is ready (R6)

11. `release-ready` (high), after 9
12. `release-draft` (high), after 11
13. `draft-before-merge` (high), after 3 and 11
14. `try-it` (medium), after 7 and 12
15. `verify-waits` (medium), after 12, 13 and 14

**Checkpoint 4:** success criterion 4 holds in tests. The main session reads every place that merges into `develop` or marks a PR ready, and
finds none that could leave a release PR ready for unchecked work.

### Phase 5: Build and Verify recover by themselves (R5, R4.4, R7)

16. `run-claims` (high)
17. `claims-kept` (high), after 3 and 16
18. `fix-loop-rounds` (high), after 13, 14 and 16
19. `failed-check-fix` (high), after 11 and 18
20. `clean-worktrees` (high), after 3
21. `no-attempt-lost` (medium)
22. `retry-blocked` (medium), after 3 and 21
23. `keep-going` (medium), after 15, 17, 19, 20 and 22

**Before issue 16, done by the main session itself:** step M2 below.

**Checkpoint 5:** success criteria 3 and 5 hold in tests, and the evals pass.

### Phase 6: Ship (R8)

24. `release-0-14-0` (medium), after 10 and 23

**Checkpoint, before Gate 2:** every success criterion holds, CI and the evals pass on the PR, and the PR
says what the spec lists as not proved before release.

## Main session steps

**M1, pictures on both systems.** After issue 4, push the branch and open the build's PR as a draft, since plugin-ci runs on PRs. The test
that makes a picture must pass in the extension job, on Linux and on Windows. If it can't be made to pass on one, stop and tell the owner
before Define is built on it.

**M2, which session is it.** Before issue 16, see in a real session, on Windows and in the cloud, how a script that Claude runs can
know its session, since only a hook is told. Record what was seen on the issue. If there is no way in one of them, a claim there is never its own: a
session that was cut off then waits two hours for its own claim. Nothing else changes.

**The toolchain tests.** An issue's Verify command runs on any machine, and leaves out the tests that need pnpm, the network and a browser.
For issue 4 the main session runs the same command with `FACTORY_TEST_TOOLCHAIN=1` set as well, and plugin-ci always does.

**The evals** need Linux or macOS. Once the PR is open, plugin-evals runs them for issues 5, 6, 10 and 23. On Windows, the tests only check that
each case is well formed.

## Requirements and their issues

| Requirement | Issues |
| --- | --- |
| R1 | 6 (R1.1, R1.2, R1.4, R1.5), 4 (R1.1 to R1.3), 5 (R1.4's interview), 1 and 7 (R1.6), 3 (R1.6's protection), 7 (R1.7) |
| R2 | 5 (R2.1), 8 (R2.2), 10 (R2.2, R2.3) |
| R3 | 9 (R3.1, R3.2, R3.4, R3.5), 10 (R3.1 to R3.3), 11 and 12 (R3.2's hold on the release PR) |
| R4 | 1 (R4.1, R4.2), 2 (R4.2), 3 (R4.3), 6 (R4.1's planner), 18 and 19 (R4.4) |
| R5 | 20 (R5.1), 21 (R5.2), 22 (R5.3), 16 and 18 (R5.4), 18 (R5.5, R5.7), 19 (R5.6), 23 (R5.3, R5.6 to R5.8) |
| R6 | 11 (R6.1), 12 (R6.1, R6.3, R6.5), 13 (R6.2), 14 (R6.4), 15 (R6.2, R6.3) |
| R7 | 16 and 17 |
| R8 | 24, and in each issue the criterion that older products behave as before (R8.2) |

## Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| A removal that nobody approved gets through | High | Only the merge commit's file counts, for the one issue that the PR and its branch name. Issue 3's tests try each way round |
| Two sessions build at once | High | Issue 16's tests go through every order of the calls. What can't be read counts as taken, and a merge asks again |
| A run loses its claim while its agents work | Medium | They renew it when they start and at each merge. A run that loses it stops cleanly, and the next goes on from GitHub |
| The release PR is ready for work that Verify didn't check | High | It becomes a draft before each merge and each filed fix. Ready is set only after the head was read again |
| GitHub won't make a PR a draft, or ready, from a cloud session | Medium | The merge then doesn't happen, or the owner presses the button and is told so. Both have tests |
| Cleaning removes work | High | Every condition must hold, each has a test with a worktree that fails only that one, and a folder that git doesn't list is never touched |
| Build goes round on a red `develop` | High | Only the issue for the check that failed may start, and it counts as a round |
| Five rounds spend more than was approved | High | Every Verify after the first counts, and a round starts only when the calls left cover a fix and a Verify |
| Pictures can't be made for an app, whose product has no Playwright | Medium | `check-design.mjs` takes one from a folder under `.factory/`, and names the command that puts it there |
| `verify.js`, `merge-pr.mjs` and the Verify skill change in several issues | Medium | One at a time, in order, each with its own tests. A product without the new files keeps its recorded prompts |
| Skill text says what a script no longer does | Medium | Issues 15 and 23 each read the whole skill again, and issue 24 looks for old sentences |
| The PR's `version` check stays red until issue 24 | Low | Expected. The other plugin-ci jobs must pass after each commit |

## Assumptions

- **Claims come before the longer fix loop.** R5.4 counts what each Verify used, and that is recorded in the claims. A claim that nobody renews would be half a feature, so both issues are there.
- **An app's pictures on a computer** are made with a Playwright that Define puts in a git-ignored folder under `.factory/`, since a mobile product has none of its own. The spec
  speaks of the product's or the cloud session's.
- **An app's built screens** are compared by the screenshots that its preview run keeps. A session that can't fetch those warns, and doesn't pass them.
- **A spec PR that approved no number**, from before 0.11.0, keeps two rounds. There are no approved calls that more could last on.
- **A Verify that never recorded its end** is counted by the estimate, as Build's are.
- **A Verify run's number** follows the claims, and not only the ledger, which a new session doesn't have.
- **Define makes the label `factory:owner-merge`** in the repo when it's first needed, and so does Build.
- **`needs` is the field** by which a setup step depends on another. interfaces.md speaks of it without a name.
- **The approval's part "Tests this removes"** is printed by `budget.mjs`, so that what the owner reads and what's approved come from one place.
- **The check of a plan doesn't apply to this repo's own plans.** Its files have other paths. They pass it all the same.
- **A folder in an issue's likely files** stands for one thing: a skill with its references, the evals, or the tests.
- **Area labels** are for product repos. Every issue here has `shared`.
- **Existing tests outside an issue's likely files** may need a line where the requirement changes what
  they assert. The commit says which.
- **Risk:** what decides a gate, a merge, what may be removed, whether a run may start or go on, or what is said of the owner in public is high. Contracts,
  the checklist and skill text are medium by the rubric.

## Open questions

- M2 answers what a script can know of its session. There's a way on if the answer is no.
- Only the next product can show that the owner is needed twice, and that the iOS keys can be made before Gate 1.

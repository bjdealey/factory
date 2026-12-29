# Implementation Plan: factory self-improvement, cycle 2

Source spec: [spec/SPEC.md](../spec/SPEC.md), with [interfaces.md](../spec/interfaces.md),
[CONSTRAINTS.md](../CONSTRAINTS.md) and the [ADRs](../docs/adr/) 3 to 6. Tasks are tracked as GitHub
issues; the list below is their order. The plan itself is
[plan.json](../spec/cycles/cycle-2/plan.json).

## Overview

Seventeen issues make the factory work in cloud sessions, size Build's budget from the approved plan,
and give released products a route for new features. They ship as 0.11.0. They are built one at a time
on one branch, one commit each. Every commit leaves `npm test`, `npm run lint` and
`npm run typecheck` green, with generated workflow code up to date (`npm run workflows`).

The estimate is 154 agent calls, 24% of a week, against the 30% cap.

## Architecture decisions

- One translator turns GitHub commands into REST, in cloud sessions only
  ([ADR 3](../docs/adr/0003-rest-in-one-place.md)). It goes first, because everything else reads
  through it.
- Build merges through a script that can only reach `develop`
  ([ADR 4](../docs/adr/0004-merge-script.md)).
- The spec PR adds a file with the approved issues and calls, read from its merge commit
  ([ADR 5](../docs/adr/0005-approved-budget.md), [ADR 6](../docs/adr/0006-cycle-issues.md)). One module,
  `lib/cycle.mjs`, reads it for Gate 1, Build, the rebuild and the release PR.
- The least a run needs for an issue moves to `lib/waves.mjs`, which `npm run workflows` already copies
  into `workflows/build.js`. So the check and the workflow can't disagree.
- No file under `guard/` changes.

## Task list

### Phase 1: GitHub from the cloud (R1, R2.2 to R2.5)

1. #56 (high)
2. #57 (high), after 1
3. #58 (high), after 2

**Checkpoint 1, done by the main session itself:** step M1 below. Don't start issue 4 until it passes.

### Phase 2: Every stage in a cloud session (R1.5, R2, R3, R4)

4. #59 (high), after 2
5. #60 (high), after 4
6. #61 (high), after 5
7. #62 (high), after 3 and 6
8. #63 (medium), after 1
9. #64 (high), after 3 and 4

**Checkpoint 2:** the main session repeats criterion 1 from step M1, now with no exceptions. Success
criteria 3 and 7 hold in tests.

### Phase 3: The approved budget (R5, R6.4)

10. #65 (high), after 2
11. #66 (high), after 10
12. #67 (high), after 7 and 11

**Checkpoint 3:** success criteria 4 and 5 hold in tests.

### Phase 4: Features on a released product (R4.2, R6)

13. #68 (medium), after 10
14. #69 (high), after 11
15. #70 (medium), after 9 and 13
16. #71 (high), after 8, 14 and 15

**Checkpoint 4:** success criterion 6 holds in tests, and the skill evals pass.

### Phase 5: Ship (R7)

17. #72 (medium), after 6, 12 and 16

**Checkpoint, before Gate 2:** every success criterion holds, CI and the evals pass on the PR, and the
PR says what the spec lists as not proved before release.

## Main session step

**M1, success criteria 1 and 2.** In this cloud session, with a checkout of `factory-sandbox` and this
branch's scripts, after issue 3:

- `ledger.mjs rebuild`, `status.mjs`, `build-plan.mjs` and `verify-plan.mjs` read GitHub without an
  error about access. Until issues 5, 6 and 8 land, `build-plan.mjs` may still report its `protection`
  and `skills` checks as failed, and `verify-plan.mjs` its `skills` and `sentry` checks. Nothing else may
  fail for want of access.
- Open one small docs PR. Make it a draft, then ready again, each time reading the state back.
- With its base set to `main`, `merge-pr.mjs` refuses it. With its base set to `develop` and its checks
  passed, `merge-pr.mjs` merges it. Merging the spec PR approved that one merge, and no other.

Run it with the scripts, not by hand, and record the result on issue 3. If the draft route doesn't
exist, or REST can't merge, stop and tell the owner before building on it.

## Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| The session's draft route has never been used | High | Issue 2, then M1. If it fails, the block is still recorded and the owner presses the button |
| Recorded REST answers hide a wrong idea of the API | High | M1 runs the real thing before anything depends on it |
| The two paths drift apart | High | Shape tests for each command, and a test that fails on a command without a cloud form |
| `merge-pr.mjs` holds the line for `main` alone, as the guard doesn't look inside scripts | High | Its refusals are tested one by one, anything unreadable refuses, and `main`'s ruleset still stands |
| An unreadable setting passes for a missing one, or the other way round | High | Only `NotReadableHereError` is excused, and only in the checks R3 names |
| A rebuild takes the last cycle's gate for this one | High | Criterion 6 is tested from an empty ledger, row by row |
| A feature run from a new cloud session can't be proved before release | High | Stated in the PR. It is the first thing to do after Gate 2 |
| `start/SKILL.md` changes in issues 9, 15 and 16 | Medium | One at a time, in that order, each with its own tests |
| The PR's `version` check stays red until issue 17 | Low | Expected. The other plugin-ci jobs must pass after each commit |

## Assumptions

- **`new-repo.mjs` keeps needing a computer.** Creating a product from the cloud is out of scope, so its
  `repo create` and `label create` fail by name in the cloud, and R1.4's test lists them as such.
- **`gh event listen`** has no REST form. In the cloud it answers as a `gh` without that command does,
  and `wait-pr.mjs` already polls then.
- **Reads of variables and secrets** are sent as REST, and the cloud's refusal becomes
  `NotReadableHereError`. They count as having a cloud form.
- **`merge-bump.mjs`** merges through REST locally too, since it shares `merge-pr.mjs`'s function. That is
  within criterion 8's exception for the two scripts.
- **`budget.mjs` writes `approval.json`**, because it has the estimate. The spec names no script for it.
- **The release PR marks a feature's issues** from `approval.json`, not from the issue marker, because
  the marker's cycle decides nothing but reuse.
- **A new product's spec PR** still opens at the end of Define, not as a draft. Only a feature's opens
  with its first commit.
- **The evals have no GitHub**, so the two new cases give the commands' output in the prompt, as the
  Operate cases do.
- **A folder in an issue's likely files** (`evals/`, `tests/fixtures/gh-rest/`) stands for the small
  files that one case or recording needs.
- **Area labels** are for product repos. Every issue here has `shared`.
- **Existing tests outside an issue's likely files** may need a line where the requirement changes what
  they assert. The commit says which.

## Open questions

None that stop the build. M1 answers whether the draft route works.

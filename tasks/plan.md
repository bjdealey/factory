# Implementation Plan: factory self-improvement, cycle 1

Source spec: [spec/SPEC.md](../spec/SPEC.md), with [interfaces.md](../spec/interfaces.md),
[CONSTRAINTS.md](../CONSTRAINTS.md) and the [ADRs](../docs/adr/). Tasks are tracked as GitHub issues;
the list below is their order.

## Overview

Eleven issues fix the five faults that interrupted the first pilot, then ship them as 0.10.0. They are
built one at a time on one branch, one commit each. Every commit leaves `npm test`, `npm run lint` and
`npm run typecheck` green, with generated workflow code up to date (`npm run workflows`).

## Architecture decisions

- Verify starts the live Sentry check itself, after staging runs the commit
  ([ADR 1](../docs/adr/0001-dispatch-from-verify.md)). A product without the workflow gets a warning.
- The quality gate remembers the tests it gave up on, per branch
  ([ADR 2](../docs/adr/0002-quality-gate-memory.md)).
- The Sentry work goes first: it is the least certain, and its result needs the owner's sandbox.
- `verify.js` learns to carry warnings before `verify-plan.mjs` sends any, so none is ever lost.

## Task list

### Phase 1: Sentry on staging, and loops per release (R1, R2)

1. #41 (high)
2. #42 (high), after 1
3. #43 (medium)

**Checkpoint:** plugin-ci's `templates` job passes. The owner can start step O1 below.

4. #44 (medium)
5. #45 (high), after 2, 3 and 4

**Checkpoint:** success criteria 1, 2 and 3 hold in tests.

### Phase 2: Quality gate (R4)

6. #46 (high)
7. #47 (high), after 6

**Checkpoint:** success criteria 5, 6 and 9 hold.

### Phase 3: Build and the guard (R3, R5)

8. #48 (high)
9. #49 (high)

**Checkpoint:** success criteria 4 and 7 hold, on Linux and Windows.

### Phase 4: Ship (R6)

10. #50 (low), after 5, 7 and 8
11. #51 (medium), after 9 and 10

**Checkpoint, before Gate 2:** every success criterion holds, O1 is done, and the draft PR is marked
ready.

## Owner step

**O1, success criterion 8.** On `factory-sandbox`, with this cycle's route, script and workflow on its
`main` and `develop`, and staging running `develop`'s HEAD:

- `gh workflow run staging-sentry.yml --ref develop -f sha=<staging's commit>` must pass, without the
  `sentry-unreadable` annotation;
- the same command with any other full commit must fail.

Link both runs in the release PR. Any time after issue 2 will do; early is better.

## Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Stubs hide a wrong idea of Sentry's API | High | O1 early, before the rest depends on it |
| The real `SubagentStop` payload doesn't name the agent's worktree | High | #46 captures it before changing the code. If the folder isn't there, stop: R4.6 needs a new decision |
| The gate remembers a failure it misread | High | Anything it can't name always blocks |
| A public route uses up the Sentry quota | Medium | One event in 10 seconds, 20 per process; none in production |
| Two worktrees write the gate's state at once | Medium | Read again before each write, and change only one's own entries |
| The draft PR's `version` check stays red until issue 11 | Low | Expected. The other plugin-ci jobs must pass after each commit |

## Assumptions

- **Criterion 8** is owner step O1. The build agent has no access to the sandbox. #51 keeps the
  release PR a draft until both runs are linked.
- **Criterion 9** is in #46's acceptance. The builder captures the payload with the installed
  `claude` CLI, in a throwaway repo with a hook that logs its input. If the CLI can't run there, the
  issue is blocked for the owner.
- The spec gives no exit code for `/healthz` reporting another commit, or staging being unreachable.
  Both exit 1, which criterion 8 needs.
- The test event's `id` comes from the workflow's run id and attempt, since the only input is `sha`.
- "The run failed" blocks for the run this invocation started. One that had already failed is replaced
  by a new run, and one still going for the same commit is waited for.
- "Each cut to 150 characters" (R3.5) covers a whole entry: file, line and problem. That bounds the
  reason's length.
- A `FAIL` line for a file that didn't load names no test, so the gate always blocks on it.
- Giving up again on a branch adds to its remembered tests, because only a pass clears them (R4.5).
- #41 is proved by the rendered template's own tests, which need pnpm and the npm
  registry. They ran in this environment before planning.

## Open questions

None that stop the build.

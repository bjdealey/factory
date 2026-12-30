# Implementation Plan: factory self-improvement, cycle 3

Source spec: [spec/SPEC.md](../spec/SPEC.md), with [interfaces.md](../spec/interfaces.md),
[CONSTRAINTS.md](../CONSTRAINTS.md) and the [ADRs](../docs/adr/) 7 to 10. Tasks are tracked as GitHub
issues; the list below is their order. The plan itself is
[plan.json](../spec/cycles/cycle-3/plan.json).

## Overview

Twenty-three issues let the factory take an existing repo, from a cloud session, to an iOS and Android
app in testers' hands. They ship as 0.12.0. They are built one at a time on one branch, one commit each.
Every commit leaves `npm test`, `npm run lint` and `npm run typecheck` green, with generated workflow code
up to date (`npm run workflows`).

The estimate is 187 agent calls, 29.7% of a week, against the 30% cap. Two calls are left: one more
issue, or one risk raised a level, goes over.

## Architecture decisions

- The app and its preview come first, because everything else rests on them: a rendered Expo app that
  passes its own checks, then its flows on a real emulator and simulator in this repo's CI
  ([ADR 8](../docs/adr/0008-preview-on-github.md)).
- `templates/mobile/` goes on top of `templates/common/` and replaces the files that differ, such as
  `package.json` and `factory-check.mjs`. The common files change only where success criterion 7 allows,
  so web products stay as they are.
- One module, `lib/product.mjs`, reads and checks `.factory/product.json`. Creating, adopting, the preview,
  Verify and the ledger all read the settings through it.
- `release.yml` writes the store track itself ([ADR 9](../docs/adr/0009-testers-not-public.md)). It is built
  in two issues: the release that works, then the release that a store refuses.
- Adoption is built in the order it runs: check, add, open the PR, finish
  ([ADR 7](../docs/adr/0007-adopt-in-place.md)). The refusals come first, as a command that changes nothing.
- One module, `lib/adoption.mjs`, says where an adoption is, so four commands can't disagree.
- A mobile product is only mobile ([ADR 10](../docs/adr/0010-one-platform-per-product.md)).

## Task list

### Phase 1: The app runs (R1.1, R1.2, R2.1, R2.2)

1. #78 (high)
2. #79 (high), after 1

**Checkpoint 1, done by the main session itself:** step M1 below. Don't start issue 3 until it passes.

### Phase 2: A mobile product in the pipeline (R1.3 to R1.6, R2.6, R4)

3. #80 (high), after 1
4. #81 (medium), after 3
5. #82 (medium), after 4
6. #83 (high), after 2 and 3
7. #84 (high), after 1

**Checkpoint 2:** the web render differs from 0.11.3's only as criterion 7 allows. Every guard case from
before keeps its verdict.

### Phase 3: Verify without staging (R2.3 to R2.5, R2.7)

8. #85 (medium), after 2 and 3
9. #86 (medium), after 2 and 4
10. #87 (high), after 8 and 9

**Checkpoint 3:** success criterion 2 holds in tests, and web's Verify tests pass unchanged.

### Phase 4: Release to testers (R3, R6.3, R6.4)

11. #88 (high), after 3
12. #89 (high), after 11
13. #90 (medium), after 8 and 12
14. #91 (medium), after 10 and 13
15. #92 (high), after 13

**Checkpoint 4:** success criterion 6 holds in tests. The main session reads the rendered `release.yml`
once more against R3.2: no path leads to a public track.

### Phase 5: Existing repos and the cloud (R5, R6.1 to R6.3, R6.5)

16. #93 (medium), after 3, 4 and 15
17. #94 (high), after 3
18. #95 (high), after 11, 15 and 17
19. #96 (high), after 18
20. #97 (high), after 19
21. #98 (high), after 20
22. #99 (medium), after 16 and 21

**Checkpoint 5a, after issue 18:** the main session does the first half of step M2.
**Checkpoint 5b, after issue 20:** the second half of M2.
**Checkpoint 5c, after issue 22:** success criteria 4 and 5 hold in tests, and the skill evals pass.

### Phase 6: Ship (R7)

23. #100 (medium), after 5, 6, 7, 14 and 22

**Checkpoint, before Gate 2:** every success criterion holds, CI and the evals pass on the PR, and the PR
says what the spec lists as not proved before release.

## Main session steps

**M1, the first half of success criterion 1.** After issue 2, push the branch and open the build's PR as a
draft, since plugin-ci runs on PRs:

- The rendered product passes `factory:check` and `pnpm build` in CI.
- The preview job passes on an Android emulator and on an iOS simulator. The app reports the right commit.
- In this cloud session, read both jobs' logs through `gh api` and find the `factory:preview` line in each.
- Note how long each job took. If either is near 60 minutes, say so before issue 8 sets its limits.
- Save the logs, with names replaced, in `tests/fixtures/mobile/`. Issue 8's tests read them.

Record the result on issue 2. If either platform can't be made to pass, stop and tell the owner before
building on it.

**M2, success criterion 3.** Clone `pocket-music-player` from this session's checkout into a temporary
folder, with a local bare repo as its `origin` and a stand-in for `gh`. Nothing is pushed to the real repo.

- After issue 18: `--check`, then the adoption commit. Only the merged four files change. `original:test` runs
  the same tests as `npm test` did, and they pass. `factory:check` passes. The site's files are as they were.
- After issue 20: merge the adoption in the local copy, make one more change to the site, then run
  `--finish`, twice.

Record the result on issues 18 and 20.

## Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| The app or its flows can't run reliably on GitHub's machines | High | Issues 1 and 2, then M1, before anything rests on them |
| No real Expo build or store submission can be tried here | High | A stand-in for `eas` in every outcome, and the PR says so. The first mobile product tries it |
| The stand-in hides a wrong idea of what `eas` prints | High | Issues 11 and 12 take its commands and output from Expo's documentation and the pinned CLI, and anything unreadable fails the release |
| A mistake sends a build to the public | High | `release.yml` sets the track, tests try to change it, the guard blocks other tools, Build can't touch the files |
| Adoption damages an existing repo or its live site | High | It works in a temporary worktree and refuses before it changes anything. M2 tries the real shape, and the owner merges |
| A wrong "ready" lets an untested app reach Gate 2 | High | Exit 0 needs one valid line for each platform with the right commit. Issue 6 protects where it comes from |
| A change to the common template reaches web products | High | Issue 3's comparison with 0.11.3's render runs on every commit after it |
| The budget has two calls to spare | Medium | Merging approves 236 for Build, 1.5 times the estimate. If the least that is left can't finish an issue, stop and tell the owner |
| The emulator and simulator jobs make every push to the PR slow | Medium | plugin-ci cancels an older run. Push once for each issue, not for each fix |
| Expo's packages move on during the build | Medium | Exact versions, set in issue 1 from what `expo install --check` accepts |
| `adopt-repo.mjs` and `start/` change in several issues | Medium | One at a time, in order, each with its own tests |
| The PR's `version` check stays red until issue 23 | Low | Expected. The other plugin-ci jobs must pass after each commit |

## Assumptions

- **`expo install --check` runs in CI only.** The cloud can't reach Expo's service, so a local run of the
  toolchain test leaves that one check to a plugin-ci step.
- **The preview job runs in this repo's CI as a copy of its steps**, because GitHub can't start a workflow
  file from a rendered folder. A test keeps the two the same.
- **The mobile render leaves out the common files that only a web product uses**, such as Playwright's config
  and `e2e/`.
- **The quality gate doesn't change.** `factory:check` runs the affected Jest and Vitest tests itself.
- **`mobile` with `web` or `api` is refused by both scripts** through the one check in `lib/product.mjs`.
- **An adopted repo's `paths-ignore`** is added to the rendered `release.yml` by `adopt-repo.mjs`. The web
  template's own `release.yml` stays the same, as criterion 7 asks.
- **The adoption's merge starts no release**, because the merged `package.json` has the factory's version,
  0.0.0, which the release plan skips.
- **The adoption commit has a lockfile**, since `ci` installs from it.
- **`setup-check.mjs --product` lists the steps in a cloud session** without checking them, so that the owner
  can see the browser route there. It still exits 1.
- **Taking a flow out of the run by its tag** counts as removing the flow (R2.6).
- **Operate's setup steps are offered to mobile products**, as the spec keeps what works unchanged. Its
  files don't change.
- **A folder in an issue's likely files** stands for one thing: a template, a test folder, the recorded
  logs, the evals, or the `start` skill with its references.
- **Area labels** are for product repos. Every issue here has `shared`.
- **Existing tests outside an issue's likely files** may need a line where the requirement changes what
  they assert. The commit says which. The same goes for a sentence in a skill that a change makes wrong, such
  as `setup/SKILL.md` in issue 15.
- **Risk:** what decides a gate, a merge, a release or the owner's files is high. Reading logs, contracts
  and skill text are medium by the rubric.

## Open questions

None that stop the build. M1 answers whether the preview works on both platforms, and how long it takes. Only
the first mobile product can show whether Expo and the stores accept what `release.yml` sends.

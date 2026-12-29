# One issue through Build

What `workflows/build.js` does with each `factory:ready` issue. Issues run in waves by
dependency, at most `maxParallel` (6) at a time; an issue starts only when everything it depends
on is merged into `develop`.

| Phase | Agent | What it does | Done when | Attempts |
| --- | --- | --- | --- | --- |
| Implement | `factory:implementer` (Sonnet), own worktree | Labels the issue `factory:in-progress`; branch `feat/<n>-<slug>` from `develop`; `context-engineering` → `source-driven-development` → `test-driven-development` → `incremental-implementation` → `frontend-ui-engineering` (web) → `factory:verification-before-completion`; opens the PR with `git-workflow-and-versioning` | The issue's Verify command and `pnpm factory:check` pass; PR into `develop` with `Closes #n` | 2 |
| Review | `factory:reviewer`, panel by risk ([review-panel.md](review-panel.md)) | Runs `constraint-check.mjs`, then reviews through its skills; returns `blocking` and `nits` | No reviewer has a blocking finding | `reviewRounds` (3) |
| Fix | `factory:implementer` in fix mode, own worktree | Fixes every blocking finding; only the reviewers that blocked, or crashed, review again. After a failed attempt the next one is told what it said | The fix is pushed | `fixRounds` (2) |
| CI and merge | `factory:fixer` (Sonnet), own worktree | Waits for the checks; fixes a red one or a conflict with `develop` (merging `develop` in, never force-pushing); runs `merge-pr.mjs`, which re-runs the constraint check, reads every check and squash-merges into `develop`; closes the issue | Merged | `fixAttempts` (3) |

An issue whose PR an earlier run opened starts at Review. A dead agent (`null`) counts as a
failed attempt, and a round in which reviewers only crashed uses a round but no fix. Nits never
block; they're counted in the result.

Product repos keep `main` as the default branch, so `Closes #n` doesn't close an issue when its
PR merges into `develop`: the fixer closes it, and a closed issue is what `ledger rebuild` and
`build-plan.mjs` count as done.

## Agent calls

Starting an issue reserves its minimum: implement (unless its PR exists), one call per
reviewer, one CI-and-merge, and one to record a block. Retries and fix rounds are extra and run
only while the run stays within `maxAgentCalls`. When the budget can't cover the next issue,
nothing new starts and the run ends `interrupted`. When it can't cover an in-flight retry, that
issue stops with its PR open, and the next run carries on from review.

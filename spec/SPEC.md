# Spec: factory self-improvement, cycle 2

## Objective

Three faults keep the owner tied to a computer. The factory's scripts and agents use GitHub commands
that cloud sessions refuse. Build stops at 160 agent calls whatever the owner approved. And a released
product has no way to start its next feature. This cycle fixes all three.

The contracts are in [interfaces.md](interfaces.md). "Cloud" means a Claude Code cloud session, where
`CLAUDE_CODE_REMOTE` is `true`.

## What a cloud session allows (measured 29 December 2026)

| Works | Refused |
| --- | --- |
| REST through `gh api`; `gh run list` and `view`; `gh pr diff` | GraphQL, so `gh pr view`, `list`, `checks`, `create`; `gh issue`; `gh repo view`; `gh release list` |
| Reading rulesets, deployments, check runs, `gh api user` | Reading secrets, variables and environments; `gh auth status` |
| Making a PR a draft, or ready, through the session's own route (listed by the service, not yet used) | The same through GraphQL, the only public way |
| Pushing any branch | Deleting a branch by push |
| Plugins turned on in the owner's claude.ai account, in `~/.claude/plugins/synced/` | Marketplaces and plugins named in a repo's settings |

A session with no activity is paused, and may later be reclaimed with everything not pushed.

## Requirements

### R1 The scripts work in the cloud

1. In the cloud, every GitHub command the plugin's scripts run gets its answer from REST, in the shape
   the script already expects. Elsewhere nothing changes
   ([ADR 3](../docs/adr/0003-rest-in-one-place.md)). That includes scripts that start `gh` themselves.
2. A command or field with no REST form fails with its name. It never returns a partial answer.
3. Lists are read page by page up to the limit asked for. A failed page fails the call.
4. A test lists every GitHub command in `scripts/` and fails if one has no cloud form.
5. A PR's draft state has no public REST call. The cloud uses the session's own route for it. If that
   route fails, `block-issue.mjs` still records the block, and `build-plan.mjs` asks the owner to press
   "Ready for review" on that PR.

### R2 The agents work in the cloud, and merging stays safe

1. Build's, Verify's and Define's instructions use `scripts/gh.mjs` for issues, PRs and runs, everywhere.
   It accepts only the commands in interfaces.md, and none of them merges, releases, deletes, starts a
   workflow or changes a PR's base.
2. Build's PRs are merged by `scripts/merge-pr.mjs`, locally and in the cloud. It merges only into
   `develop`, only a ready PR from the same repo that passes the constraint check, and only a commit
   whose `ci` passed and which has no failed or unfinished check
   ([ADR 4](../docs/adr/0004-merge-script.md)).
3. It never merges into `main`, whatever its arguments. The guard doesn't change.
4. A PR already merged into `develop` counts as success, so a retry is safe. A branch that can't be
   deleted is reported, not a failure.
5. Everything the two scripts publish has Railway addresses removed: titles, subjects, comments and
   bodies, given as `--flag value`, `--flag=value`, a file or stdin.

### R3 The checks tell "missing" from "can't be read here"

1. `/factory:doctor` accepts a cloud session's GitHub access and finds account plugins.
2. The setup checklists need the owner's computer. In the cloud, `/factory:setup` says so and changes
   nothing. A feature on a released product doesn't run them: the product was set up for its first
   release.
3. The rulesets on `main` and `develop` can be read in the cloud, so Build still requires them. It
   warns that the production environment's settings couldn't be read.
4. The staging address comes from `STAGING_URL`, then the repo variable, which the cloud can't read. So
   the owner sets `STAGING_URL` once in the cloud environment they use for the product. Without it,
   the newest successful `staging` deployment on GitHub with a Railway app address is tried. Verify
   uses an address only if its `/healthz` reports the commit, and otherwise stops with the setting as
   its one fix. Build's agents get the address from the same command.
5. If the environment's network blocks staging, Verify stops with one fix: which host to allow, and
   where. It names the host only in the session, never on GitHub.
6. When Sentry's settings can't be read, the live `staging-sentry` run decides. A product without that
   workflow gets a warning in the release PR.

### R4 A cloud session can start, wait and carry on

1. `/factory:doctor` in a cloud session without `factory`'s or `agent-skills`' plugin says to turn it on
   in the claude.ai account and start a new session. The README has the same step.
2. In a new cloud session, `/factory:resume` rebuilds the ledger from GitHub without questions, and
   carries on from any stage below:

   | GitHub shows | Stage | Resume runs |
   | --- | --- | --- |
   | a draft spec PR | `gate1`, not yet reached | `/factory:start --continue` |
   | the spec PR ready for review | `gate1` | the wait for Gate 1 |
   | it merged, but its issues are still `factory:planned` | `gate1`, merged | Gate 1's follow-up, then Build |
   | the release PR merged, with no release published since | `gate2`, merged | Verify's release watch |

3. At both gates in the cloud, the skill subscribes to the PR if the session has a tool for it, and
   says that `/factory:resume` carries on if nothing happens after the merge.
4. A PR event only wakes the session. What to act on always comes from `wait-pr.mjs`, which ignores
   people without write access, so a stranger's comment is never followed.
5. Build pushes each issue's branch and opens its PR before review, as today, so a reclaimed session
   loses at most the issues being implemented.

### R5 Build may spend what the owner approved

**Fault:** the pilot's plan needed two runs of 160 calls and stopped after the first. Build and Verify
used 401 calls against an estimate of about 274.

1. The spec PR states the most agent calls Build may use for this plan: the estimate for Build times
   1.5, rounded up, and at least 40. Merging it approves that number
   ([ADR 5](../docs/adr/0005-approved-budget.md)). The PR shows the week's share for the estimate and
   for this ceiling. The 30% cap applies to the estimate, as today.
2. The number and the plan's issues are in a file the PR adds. They are read from the merge commit on
   `main`, so nobody can change them afterwards.
3. Build's limit for a run is the approved number less what this cycle's Build runs have used. Fix
   loops count towards it.
4. Each run is recorded on the spec PR in one comment, when it starts and when it ends, so a new
   session knows. A run that never recorded its end is charged 1.5 times the estimate of the issues it finished, plus
   the plain estimate of each it left with an open PR, and never more than its limit. An issue the next
   run was given again wasn't finished. That is an approximation, and the report says so.
5. Before starting, Build says how many calls it expects and may use, and whether it should finish.
6. When what's left can't pay for the cheapest issue still to build, Build blocks with what's left and
   the one command that allows more. It never raises the number itself.
7. `--max-agent-calls <n>` sets one run's limit, and passes the budget check for that run. Only the
   owner gives it. The run's use still counts.
8. A product whose spec PR has no approved number keeps 160 a run. If the plan needs more, Build says
   so before it starts.

### R6 New features on a released product

1. `/factory:start "<feature>"` in a product repo starts a new cycle when the last release PR's release
   was published and nothing is in progress. Otherwise it says what's in progress and changes nothing.
   Outside a product repo it starts a new product, as today.
2. The interview asks only what the request and the repo leave open, at most 3 questions, and ends
   with the owner's yes. If blocked issues are left from before, it lists them, because they would
   stop Verify.
3. Define works on `factory/spec-<slug>`, from `main`, and opens the spec PR as a draft with its first
   commit. It writes `spec/features/<slug>.md` and updates the spec, constraints, interfaces and ADRs
   only where the feature changes them. The doubt review, plan and budget are as for a new product. The
   PR is marked ready for Gate 1.
4. Merging the spec PR makes only its own issues ready. Other `factory:planned` issues stay parked
   ([ADR 6](../docs/adr/0006-cycle-issues.md)). An issue that the owner, Verify or a change request
   labels `factory:ready` is built, as today.
5. A plan key used in an earlier cycle makes a new issue. The release PR lists every issue closed since the last release published before this cycle's Gate 1,
   and marks the ones that belong to the feature.
6. A new cycle clears both gates, so Verify can't mistake the old approval or release for this one. Its
   ledger stage is `gate1`, never `define`, because the guard lets Claude edit a product's Claude
   settings during `define`.
7. Each Define step's result is committed on the branch, the doubt review and plan included, so it can
   be continued in a new session or on another machine. A step counts as done only if this branch
   changed its file.
8. Closing the spec PR drops the feature, and the product is released again. Reopening it picks the
   feature up again.
9. `status` and `resume` on a released product say how to add a feature.
10. Hotfixes and support tasks keep working while a cycle runs.

### R7 Shipping

1. The version is 0.11.0. The README covers cloud use, budgets and features, and what existing
   products need to do.
2. No text still describes the old behaviour.

## Tech stack

Plain Node.js 22 or later with `node:test`, no runtime dependencies. GitHub Actions runs CI on Linux
and Windows.

## Commands

    npm ci
    npm test
    npm run lint
    npm run typecheck
    npm run workflows          copies shared code into the workflow scripts
    claude plugin validate plugins/factory

## Testing strategy

- Each requirement gets a test that fails on today's code and passes after the change.
- REST answers in tests are recorded from the real API, with names and addresses replaced.
- Work that depends on a paused or reclaimed session is tested by rebuilding from GitHub alone.
- For each GitHub command, one test compares the REST answer's shape with what `gh` returns.
- Existing tests change only where a requirement changes what they assert, and the commit says which.
- The skill evals gain a feature start on a released product, and one at a stage that refuses it.

## Boundaries

- **Always:** fail closed when a base branch, a commit or a check can't be read.
- **Ask first:** any change to the guard, a gate or a repo's protection. None is planned.
- **Never:** merge into `main`, print a secret or a Railway address on GitHub, or raise a budget
  without the owner.

## Success criteria

1. In this cloud session, against `factory-sandbox`, `rebuild`, `status`, `build-plan` and
   `verify-plan` read GitHub without an error about access.
2. In this cloud session, on one small docs PR in `factory-sandbox`: it can be made a draft and ready
   again; `merge-pr.mjs` refuses it while its base is `main`, then merges it into `develop`. **Merging
   this spec PR approves that one test merge.**
3. `merge-pr.mjs` refuses, in tests, a wrong base, a fork, a draft, a moved head, a missing, failed or
   unfinished check, and anything it can't read. An already merged PR gives exit 0.
4. A plan estimated at 240 Build calls gets a limit of 360. After a run that used 200, the next gets
   160. A run cut off early, followed by one that builds everything, isn't charged for what the second
   built. A run started with an empty ledger never reuses an earlier run's id.
5. With two parked issues and a new plan of three, merging the spec PR readies exactly three.
6. A product rebuilt from GitHub alone gives the right stage and next command in each row of R4.2, and
   during a feature's Build and Verify, without the last cycle's gates.
7. An outsider's comment at either gate wakes nothing and changes nothing.
8. Local runs make the same `gh` calls as before, except where agents now use the two scripts and Build
   records its runs.
9. `npm test`, lint, typecheck, `claude plugin validate` and the skill evals pass, on Linux and
   Windows where they run today.

**Not proved before release:** a whole feature built from a new cloud session. Account plugins come from
`main`, so it can only be tried after Gate 2. This session has the Workflow tool, a browser and the
quality checks' tools, but whether an account plugin's agents and workflows load, and whether the
owner's environment can reach staging, is unknown until then. It is the first thing to do afterwards.

## How the pipeline applies to this repo

As in cycle 1: this repo has no ledger, `develop` or staging. Work happens on
`claude/optimistic-turing-2nwyop`, one commit per issue, each reviewed before the next. `npm test`,
lint and typecheck stand in for `factory:check`, and CI plus the criteria above for Verify. One PR into
`main` is Gate 2.

## Out of scope (deferred)

- **Setup:** checked tokens, filled-in commands, Operate's scheduled tasks.
- **Design step** in Define.
- **Verify's late and repeated findings.**
- **Creating a new product from the cloud.** It needs the Railway and Sentry setup, on a computer.
- **Two features at once.** One cycle runs at a time.
- **Setup checks in the cloud.** Most need the owner's computer.
- **Calibrating the per-issue estimates.** One pilot is too little; the 1.5 covers what it showed.

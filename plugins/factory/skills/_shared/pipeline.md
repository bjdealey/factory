# Factory pipeline

The one place that says which stage comes next and which skills each stage calls, in order.
Stage skills link here instead of copying it. `scripts/doctor.mjs` reads the **Skills** table at the
end, so keep its format: one skill per row, with its full name in backticks in the first column.

## Rules

- Call every skill by its full name: `agent-skills:<name>` for the agent-skills plugin
  (`agent-skills@addy-agent-skills`), and `factory:<name>` for this plugin's own and vendored
  skills. Never leave a step to a skill triggering by itself.
- There are two human gates: merging the spec PR (gate 1) and merging the release PR (gate 2).
  Every other step runs without asking, except in Define: the interview, the drawn screens and the setup.
- The ledger (`.factory/ledger.json`) records the stage. Change it only through
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs"`, never by editing the file.

## Stages

| Stage      | Run by                | Who acts                           | Moves on when                                        |
| ---------- | --------------------- | ---------------------------------- | ---------------------------------------------------- |
| `define`   | `/factory:start`      | Claude, and you for the interview, the screens and the setup | the spec PR is marked ready: `gate1`      |
| `gate1`    | you                   | You                                | you merge the spec PR: `build`                       |
| `build`    | `/factory:build`      | Claude                             | every issue is done: `verify`                        |
| `verify`   | `/factory:verify`     | Claude                             | the release PR is open: `gate2`                      |
| `gate2`    | you                   | You                                | you merge the release PR and it's published: `released` |
| `released` | the release workflow  | nobody                             | the support tasks start: `operate`                   |
| `operate`  | scheduled cloud tasks | nobody                             | `/factory:start "<feature>"` starts the next cycle: `gate1` |
| `blocked`  | `/factory:resume`     | You fix the reason it gives        | `ledger unblock` returns to the stage it stopped at  |

`/factory:resume` works out the stage from GitHub and hands off to whichever command runs it.

## Skill order per stage

### Define (`/factory:start`)

For a feature on a released product, steps 1, 3 and 4 don't run, steps 5 to 9 run only for what it
changes, and the spec PR opens before the spec is written (`skills/start/references/feature.md`).

1. `factory:setup`, quick check of the machine setup.
2. `agent-skills:interview-me` writes `spec/INTENT.md`. This is the step that waits for your
   answers. Before it restates what you want, `factory:name` chooses the product's name, judged by the name judge
   (`agents/name-judge.md`). It asks nothing.
3. `agent-skills:idea-refine`, only if the interview ended below about 80% confidence.
4. Create and protect the product repo, then the setup that the release needs, one step at a time
   (`skills/start/references/setup.md`). It ends before the spec PR is marked ready.
5. `agent-skills:spec-driven-development` writes `spec/SPEC.md`. Its approval stops are folded
   into gate 1.
6. `agent-skills:constraint-driven-development` writes `CONSTRAINTS.md`.
7. Draw the key screens in `spec/design/`, judged by the design critic (`agents/design-critic.md`). This step waits for your yes too.
8. `agent-skills:api-and-interface-design` writes `spec/interfaces.md`.
9. `agent-skills:documentation-and-adrs` writes `docs/adr/`.
10. `agent-skills:doubt-driven-development`, run by the doubter agent (`agents/doubter.md`) with no prior
    context. Each finding is fixed or listed under "Known risks".
11. `agent-skills:planning-and-task-breakdown`, run by the planner agent (`agents/planner.md`), writes
    `tasks/plan.md` and the plan JSON.
12. Budget estimate (cuts are agreed now, before any issue exists), then `create-issues.mjs`
    makes the GitHub issues, and the spec PR (`factory:spec`) opens as a draft. It's marked ready once the design
    check passes and no setup step is left that could be done.
13. Gate 1: `wait-pr.mjs` waits in the background; comments are applied to the PR, and the merge
    hands off to Build through `gate1-passed.mjs`.

### Build (`/factory:build`), for each issue

Run by the Build workflow (`workflows/build.js`); the review panel, attempts and failure policy
are in `skills/build/references/`.

1. Implement, in its own worktree: `agent-skills:context-engineering`,
   `agent-skills:source-driven-development`, `agent-skills:test-driven-development`,
   `agent-skills:incremental-implementation`, `agent-skills:frontend-ui-engineering` (web,
   mobile and extension issues only), then `factory:verification-before-completion`.
2. Open the PR with `agent-skills:git-workflow-and-versioning`.
3. Review, scaled by risk:
   - low: `agent-skills:code-review-and-quality` and `agent-skills:code-simplification`;
   - medium: the low panel plus `agent-skills:security-and-hardening`;
   - high: `agent-skills:code-review-and-quality` with `agent-skills:constraint-driven-development`
     (lead), `agent-skills:security-and-hardening`, `agent-skills:performance-optimization`, and
     `agent-skills:accessibility-engineering` for web, mobile and extension issues.
4. Fix review findings and CI failures with `agent-skills:debugging-and-error-recovery`.
5. Merge into `develop` once CI is green.

### Verify (`/factory:verify`)

1. Wait until staging runs `develop`'s HEAD, through the platform's ship contract
   (`factory:ship-web` preview). A mobile product has no staging: wait for GitHub's run of the app built
   from that commit (`factory:ship-mobile` preview), which takes the place of staging in every check. An extension has
   neither: build that commit here and start it in Chromium (`factory:ship-extension` preview), and check that build. For a web product check that Sentry is set up and gets a test
   error from staging (where the product has `staging-sentry.yml`). Then run the checks against it, in parallel: end-to-end tests
   with `factory:webapp-testing`; a live browser sweep
   (`agent-skills:browser-testing-with-devtools` only when the chrome-devtools MCP is configured);
   `agent-skills:observability-and-instrumentation`; `agent-skills:deprecation-and-migration` when
   migrations changed; `agent-skills:security-and-hardening` and
   `agent-skills:performance-optimization` over the whole release diff; and
   `agent-skills:documentation-and-adrs`.
2. Blocking findings become issues and go back through Build, at most twice for each release.
3. Version and changelog with `agent-skills:git-workflow-and-versioning`, the release dossier
   with `agent-skills:shipping-and-launch`, then open the release PR (`factory:release`).
4. Wait for Gate 2, then watch `release.yml` read-only and record the release (stage `operate`)
   or the rollback (stage `blocked`, with release.yml's issue). A mobile release goes to testers, and one
   that fails is `blocked` with nothing rolled back. An extension's release is a zip on GitHub, and one that fails publishes nothing.

The checks run in `workflows/verify.js`; what follows each run is decided by
`scripts/fix-loop.mjs`, and the release PR's body by `scripts/dossier.mjs`. See the verify skill's
`references/` for each.

### Operate (scheduled cloud tasks)

Hotfixes write a failing regression test first with `agent-skills:test-driven-development`, then
fix the cause with `agent-skills:debugging-and-error-recovery`. Releases and automatic rollbacks
follow the ship contract (`factory:ship-web`); a rollback issue is triaged like any other bug.
A mobile product (`factory:ship-mobile`) has no rollback: a hotfix reaches testers as a newer version,
and only you can stop a bad build, in the store.
An extension (`factory:ship-extension`) has none either, and reports no errors: Operate works from the issues labelled `bug`,
and a hotfix is a new version that people install by hand.

## Skills

"Built in" names the task in `tasks/todo.md` that adds a factory skill this version doesn't have
yet. `/factory:doctor` reports those as planned rather than missing.

| Skill                                           | Stages                | Needed   | Built in |
| ----------------------------------------------- | --------------------- | -------- | -------- |
| `factory:setup`                                 | define                | required | T24      |
| `factory:start`                                 | define                | required | T35      |
| `factory:name`                                  | define                | required | -        |
| `factory:build`                                 | build                 | required | T41      |
| `factory:verify`                                | verify                | required | T45      |
| `factory:verification-before-completion`        | build                 | required | T11b     |
| `factory:webapp-testing`                        | verify                | required | T11b     |
| `factory:ship-web`                              | verify, operate       | required | T30      |
| `factory:ship-mobile`                           | verify, operate       | required | #90      |
| `factory:ship-extension`                        | verify, operate       | required | #116     |
| `agent-skills:interview-me`                     | define                | required | -        |
| `agent-skills:idea-refine`                      | define                | required | -        |
| `agent-skills:spec-driven-development`          | define                | required | -        |
| `agent-skills:constraint-driven-development`    | define, build         | required | -        |
| `agent-skills:api-and-interface-design`         | define                | required | -        |
| `agent-skills:documentation-and-adrs`           | define, verify        | required | -        |
| `agent-skills:doubt-driven-development`         | define                | required | -        |
| `agent-skills:planning-and-task-breakdown`      | define                | required | -        |
| `agent-skills:context-engineering`              | build                 | required | -        |
| `agent-skills:source-driven-development`        | build                 | required | -        |
| `agent-skills:test-driven-development`          | build, operate        | required | -        |
| `agent-skills:incremental-implementation`       | build                 | required | -        |
| `agent-skills:frontend-ui-engineering`          | build                 | required | -        |
| `agent-skills:git-workflow-and-versioning`      | build, verify         | required | -        |
| `agent-skills:code-review-and-quality`          | build                 | required | -        |
| `agent-skills:code-simplification`              | build                 | required | -        |
| `agent-skills:security-and-hardening`           | build, verify         | required | -        |
| `agent-skills:performance-optimization`         | build, verify         | required | -        |
| `agent-skills:accessibility-engineering`        | build                 | required | -        |
| `agent-skills:debugging-and-error-recovery`     | build, operate        | required | -        |
| `agent-skills:browser-testing-with-devtools`    | verify                | optional | -        |
| `agent-skills:observability-and-instrumentation`| verify                | required | -        |
| `agent-skills:deprecation-and-migration`        | verify                | required | -        |
| `agent-skills:shipping-and-launch`              | verify                | required | -        |

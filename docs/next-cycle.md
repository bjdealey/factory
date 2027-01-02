# The next cycle: 0.15.0

**Not approved.** This is the part of cycle 5's plan that didn't fit under the 30% cap. It has been through that cycle's doubt review. The next cycle starts from it, with its own spec PR. Requirement and issue
numbers are those of the draft.

## Requirements

### R7 It goes on without the computer

1. A cloud task per product, made during Define, looks every three hours. When the product is between the gates and no run is alive, it runs `/factory:resume`. That includes a spec PR that merged while no session was open. Otherwise it stops
   at once, and it asks nothing.
2. Two sessions never run Build or Verify at once. A run claims the product on the spec PR before it spends anything, and of two claims the earlier wins. A claim
   without a sign of life from its own run for two hours is over, and that run stops when it wakes. What a claim can't be read from counts as taken.
3. A session that was cut off, or moved to the cloud, is picked up the same way, within about five hours.
4. The spec PR says what the task costs: about 8 agent calls a day. Where the session has a tool for it, the task is paused outside the two gates.
5. The task is the owner's to refuse. Without it everything works as today, and the spec PR says that the computer must then stay on.

### R8 The owner can see how it's going

1. One comment on the spec PR shows progress: what's merged, what's in hand, what's left, calls used, and whether the owner is needed. Each merge updates it, with no agent call.
2. At the end of Build and after each Verify, the session gives the same in a few lines, with pictures of the built screens where it can show them.
3. When the owner asks how it's going, `/factory:status` answers in plain words: where it is between idea and release, what's next, and whether they're needed.
4. At a gate, and for a block that only they can clear, the session sends a notification to their phone if it has a tool for it. For nothing else.

### R9 The factory counts how often it needed the owner

1. Between the gates, each message and answered question of the owner's, each PR that they had to merge and each setup step left open counts as one. Only the number and the kind are kept, never the words.
2. The release PR shows the number, by kind, with the target, which is none. What can't be known, such as a session that was lost or a permission that was approved, is said and never counted as none.

## Contracts

### Blocks on the spec PR

`ledger block` and `ledger unblock` also keep one comment on the spec PR: `<!-- factory:block {"by":"owner"|"retry","stage":"verify","open":true} -->`, with the reason and the one action. `rebuild` reads it. `owner` is the default. One that can't be read is the owner's.

### The cloud task

`skills/build/tasks/continue.md` has its settings and its prompt, as Operate's tasks do: every three hours, the product repo only, no connectors, and an environment of its own, never Operate's, which holds a secret. It lists what each platform needs there: for a website, `STAGING_URL` and its host among the allowed
domains; for a mobile app, `api.expo.dev`; for an extension, nothing. Cost: 1 call when there's nothing to do, so about 56 a week. Where the session has a tool for scheduled tasks, Define makes it after the owner's yes, and it's turned on at Gate 1 and off when the release PR is ready.

The prompt runs `ledger.mjs rebuild`, since a cloud session starts without a ledger, then `status.mjs --json --offline`, and `/factory:resume` only when that prints `"resume": true`. That needs all of: Gate 1 passed; the stage is `gate1`, `build` or `verify`; no claim is alive; no open block by `owner`; and no
waiting setup step that is all that's left. A ready release PR whose head moved counts as `verify`. The step `continue-task` is optional in the setup checklist.

### Interventions

Two hooks of the plugin add to `.factory/interventions.json`, between the gates only: `UserPromptSubmit` for a message that the owner typed, and `PostToolUse` for an answered question: `{ "messages": 2, "answers": 1 }`. They tell the harness's own messages, and those of a scheduled session, from the owner's, store none of the text, print
nothing, and never fail a prompt. `run-end` and `release-ready.mjs` add what's new to

    <!-- factory:interventions {"session":"<random>","messages":2,"answers":1} -->

one comment per session on the spec PR. `dossier.mjs` adds them up, with the PRs into `develop` labelled `factory:owner-merge` and the steps that were `waiting`. It always says that approved permissions aren't counted. A run whose session left no such comment is reported as not known.


The release PR's body also gets "How often you were needed", after "Budget".

## Issues, as planned

### Keep a block on the spec PR (medium)

A session that starts without a ledger knows that the product is blocked, why, and whether only the owner can clear it.

- `ledger block` and `ledger unblock` keep one comment on the spec PR, with the marker in interfaces.md, the reason and the one action. It has the reply marker, so it wakes no wait.
- `ledger rebuild` without an earlier ledger gives the same block that the other session had. One that is closed, or that a release has put right, isn't a block.
- `by` is `owner` unless the command says `retry`. A comment that can't be read is the owner's block. One from someone without write access doesn't count.
- If GitHub doesn't take it, the block still stands in the ledger, and the command says what's missing. Running it again repairs it and makes no second comment.

### Say whether a session may carry on by itself (medium)

status.mjs answers from GitHub's state whether the product waits for a run, so that a session without the owner starts one only then.

- `status.mjs --json --offline` has `resume`, true only when all the conditions in interfaces.md hold. Tests have one case for each that fails, and every one gives false.
- `ledger rebuild` keeps what this needs: the claims that are alive, the block and who can clear it, the open setup steps, and a release PR whose head moved. What can't be read makes `resume` false.
- A spec PR that merged while no session was open gives true, and so does a ready release PR whose head moved, which counts as `verify`.
- `/factory:resume` says when another run is alive and hands off to nothing. It makes a release PR whose head moved a draft before it verifies.
- A ledger from an older version is still valid, and every existing status fixture keeps its answer.

### Pick up a stopped run from the cloud (medium)

A cloud task that the owner agreed to looks every three hours, and carries on a product that waits between the gates.

- `continue.md` has the settings and the prompt that interfaces.md gives: the product repo only, no connectors, an environment that isn't Operate's, and what each platform needs there. A test reads them.
- The prompt rebuilds the ledger, reads `resume`, and runs `/factory:resume` only when it's true. Otherwise it stops at once. It asks nothing.
- Define offers the task, says that it costs about 8 agent calls a day, and makes it only after a yes, where the session has a tool for it. Else it gives the steps. `continue-task` is optional in the checklist.
- It's turned on at Gate 1 and off when the release PR is ready. Where no tool can do that, the spec PR says so.
- Without the task everything works as today, and the spec PR says that the computer must then stay on.

### Show progress in one comment on the spec PR (medium)

The owner can see on the spec PR, and from /factory:status, what's merged, what's in hand and left, and whether they're needed.

- One comment says in plain words what's merged, in hand and left, the calls used of those approved, and whether the owner is needed. It has the reply marker, and it's edited and never posted twice.
- Each merge, and each start and end of a run, updates it with no agent call. Two updates at once leave one comment.
- If GitHub doesn't take it, the merge or the command that caused it still gives its own answer, with a warning.
- `status.mjs` prints the same words first: where the product is between idea and release, what's next, and whether the owner is needed. Its JSON keeps every field.
- The comment has nothing that isn't public already: titles, numbers and links.

### Tell the owner how it's going, and when they're needed (medium)

Each stage ends with a few plain lines and pictures of what was built, and the owner's phone is used only when they're needed.

- At the end of Build and after each Verify the session gives the progress in a few lines. Where it can show pictures, it shows those of the built screens, and it makes none just for this.
- When the owner asks how it's going, in any words, `/factory:status` answers in plain words. Its description names such questions, and the status evals pass.
- At either gate, and for a block that only the owner can clear, the session sends one notification to their phone, if it has a tool for it. For nothing else, which a skill test checks.
- No report names an internal stage, a script or a label without saying what it means.

### Count how often the owner stepped in (high)

Between the gates, two hooks count the owner's messages and answers, and only the numbers ever leave the session.

- `UserPromptSubmit` counts a message that the owner typed, and `PostToolUse` an answered question, between the gates only. Tests give both the harness's own messages and a scheduled session's, which don't count.
- They store and post no word of a message, which a test checks with a message that holds a secret. They print nothing, make no network call and always exit 0, whatever they're given.
- `run-end` adds what's new to one comment for each session on the spec PR. A failure in this never fails the run's end, and nothing is counted twice.
- A message that can't be told apart is counted as not known, and not as none.
- Outside a factory product, before Gate 1 and after the release, neither hook writes a file. Each ends within a second on a large ledger.

### Say in the release PR how often the owner was needed (medium)

The release PR gives the number by kind, beside the target of none, and says what can't be known.

- "How often you were needed" comes after "Budget": messages, answers, PRs that the owner had to merge, and setup steps that were left waiting, with the target. `checkDossier` knows its place.
- PRs into `develop` count by the label `factory:owner-merge`, and setup steps by what the merged spec PR recorded as waiting.
- A run whose session left no comment is given as not known. That approved permissions aren't counted is always said. A comment that can't be read is never none.
- `release-ready.mjs` posts the session's new numbers and brings that part of the body up to date, before it marks the PR ready. It changes nothing else there, and keeps the ticks.

## Moved here on 2 January 2027

Cleaning up worktrees made room for how the screens are designed and for working controls. It was R5.1.

### Its requirement

Before a run and after each merge, worktrees whose work has merged are removed. One with changes that aren't on GitHub is never touched, and neither is one that the factory didn't make.

### `scripts/clean-worktrees.mjs`

Removes a worktree only if all hold: git lists it, it's in the folder where Claude Code puts agents' worktrees in this repo, it isn't locked or the current one, it has no uncommitted or untracked file that git doesn't ignore, and its branch's PR is merged
with the worktree's HEAD as its head. Prints `{removed, kept: [{path, why}]}` and always exits 0: cleaning never stops a run.

### Remove worktrees whose work has merged (high)

Before a run and after each merge the disk gets back what finished agents left, and nothing that isn't on GitHub is ever removed.

- It removes a worktree only when all the conditions in interfaces.md hold. Tests have one worktree for each that fails, and every one is kept with its reason.
- One is kept when it has a changed, staged or untracked file, a commit that the merged PR's head doesn't have, or a branch whose PR can't be read.
- A worktree that someone made elsewhere, one that is locked and the current one are never touched. Neither is a folder that git doesn't list, nor what a link in the folder points to.
- It always exits 0 and prints `{removed, kept}`. `merge-pr.mjs` runs it after a merge, and the Build skill before a run. A failure in it changes neither answer.
- The tests pass on Windows, where a file in use can't be deleted: what's left is listed, and git's own list stays right.

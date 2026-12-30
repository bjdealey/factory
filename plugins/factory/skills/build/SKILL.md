---
name: build
description: Runs the factory's Build stage on a product repo - every factory:ready issue implemented, reviewed, fixed and merged into develop by the Build workflow (factory:build-workflow), without asking anything - then hands off to Verify, or reports the one action that unblocks each stuck issue. Use after gate 1 (the spec PR merged), when /factory:resume says build, or to continue an interrupted build.
argument-hint: '[--max-agent-calls <n>]'
allowed-tools: Read, Glob, Grep, Skill, Workflow, Bash(node:*), Bash(git fetch:*), Bash(git switch:*), Bash(git merge:*), Bash(git push:*), Bash(git status:*)
---

# Build: every ready issue into develop

Build runs **unattended**. It never asks the user anything: a problem it can't solve becomes a
blocked issue with the one action that unblocks it. The stage order is in
[pipeline.md](../_shared/pipeline.md); what happens to each issue is in
[per-issue.md](references/per-issue.md), [review-panel.md](references/review-panel.md) and
[failure-policy.md](references/failure-policy.md).

Arguments: `$ARGUMENTS` (`--max-agent-calls <n>` sets this run's limit. Without it, Build may use
what's left of the agent calls the owner approved by merging the spec PR, or 160 a run if that PR is
from before 0.11.0 and approved no number).

## Rules

- **The guard must be on.** The product's guard and quality-gate hooks load only in a session
  started inside the product repo, and Build's agents inherit them. Check that your working
  directory, as your environment shows it, is the product repo or one of its worktrees. If it
  isn't, tell the user to open a new Claude Code session in the product folder and run
  `/factory:build` there, and stop. Never build unguarded.
- **No questions.** Decide, and record what you assumed. The only stop is a reported block.
- **The budget is the owner's.** Pass `--max-agent-calls` only when the user typed it in this command,
  and never choose, raise or suggest having raised the number yourself.
- **Ledger:** change it only through `node "${CLAUDE_PLUGIN_ROOT}/bin/ledger.mjs"`.
- **Never merge anything yourself**, and never into `main`: the workflow's fixer merges each PR
  into `develop` once CI is green.

## 1. Check the preconditions

```bash
node "${CLAUDE_PLUGIN_ROOT}/bin/build-plan.mjs" $ARGUMENTS
```

It reads the ledger, GitHub and this checkout and prints JSON: `checks`, the workflow's `args`,
the `waves` preview, `blocked` issues, `fixups`, the `budget` and, when a cloud session couldn't read something,
`warnings`. Tell the user each warning in one line, and carry on. For GitHub, use
`node "${CLAUDE_PLUGIN_ROOT}/bin/gh.mjs"`, which takes `gh`'s arguments: plain `gh` fails in a cloud
session. When every check passes (exit 0 or 3) and
`ledger.mjs get --field stage` says `blocked`, run `ledger.mjs unblock` first: the user has
dealt with the block. Then act on the exit code:

| Exit | What you do |
| --- | --- |
| 0 | Run each `fixups[].command` (each closes an issue whose PR already merged, clears a stale label, or marks the draft PR of an issue that is ready again ready for review). If one with an `ifItFails` fails, tell the user that text, which has the PR's link, and end your turn: once they've done it, start at step 1 again. Then go to step 2. |
| 1 | If the only failed check is `develop-has-main`, run its `fix` (it merges `main` into `develop`, which is allowed, or in an older product waits for its `sync-develop` workflow), then run step 1 again. If `develop-ci` is then the only failed check and its `fix` starts `Wait for it:`, run that and step 1 again. Do each at most once. Otherwise, for the first failed check: `ledger block "<detail>: <fix>"`, tell the user the `detail` and the `fix`, and stop. A `guard` failure needs no block: just say what its `fix` says and stop. |
| 3 | Nothing is left to build. Run the `fixups` as for exit 0, then go to step 4 as if the run had ended with the `blocked` issues it lists (none means every issue is done). |
| 4 | GitHub couldn't be read. Say so, and that `/factory:resume` carries on once it can be. Stop. |

## 2. Launch the workflow

```bash
node "${CLAUDE_PLUGIN_ROOT}/bin/ledger.mjs" run-start build --issues <the numbers in step 1's args.issues, with commas> --limit <args.maxAgentCalls>
```

It records the run on the spec PR, so what Build spends survives a lost session, and prints the run
id. If it fails, no run started: tell the user its message and that `/factory:resume` tries again, and
stop. Never launch the workflow without a run id. Then call the **Workflow** tool with `name: "factory:build-workflow"` and
`args` set to step 1's `args` object with `runId` added. Pass it as a JSON **object**, never as
a string. Tell the user in a few lines:

- how many issues in how many waves, and that `/workflows` shows progress;
- from `budget`: that Build expects to use about `expected` agent calls and may use at most `limit`
  (of `approved`, with `used` spent before; "about" when `usedIsExact` is false; when `approved` is
  `null`, that the spec PR approved no number, so it's 160 a run; with an `error`, that instead);
- whether that should finish (`enough`). If not, that what's left is reported, with the command that
  allows more;
- only if `budget.unended` is there: that run never recorded an end, so it was cut off, or it's still
  going in another session, which should then be stopped, because the two would spend side by side.

 Then end your turn: the workflow runs in the background
and you're woken when it finishes. Don't poll it.

## 3. When the workflow finishes

Its result has `status` (`ok`, `blocked`, `interrupted` or `failed`), `agentCalls`, and the
lists `done`, `blocked`, `skipped`, `unfinished` and `newIssues`.

1. If the result has no `status`, the workflow itself failed, and what it spent isn't known: record no
   end (the next run counts it approximately), and run step 1 again, once. That launch carries on from
   GitHub. If it fails the same way, report that and stop. Otherwise:
2. Record the run:
   `node "${CLAUDE_PLUGIN_ROOT}/bin/ledger.mjs" run-end <runId> <ok|interrupted|failed> --agent-calls <agentCalls> --note "<n merged, n blocked, n left>"`.
   `ok` and `blocked` both record `ok`, because the run itself finished. On exit 4 GitHub didn't take
   it and nothing changed: run it once more after a minute. If it still fails, or exits 1, carry on, and
   pass its message on in your report: the next run counts this one's calls approximately.
3. For each `blocked` entry with `recorded: false`, record it yourself:
   `node "${CLAUDE_PLUGIN_ROOT}/bin/block-issue.mjs" <number> --phase <phase> [--pr <pr>] --reason "<reason>" --action "<action>"`.

## 4. Hand off

| `status` | What you do |
| --- | --- |
| `ok` | Every issue is merged into `develop`. `ledger set-stage verify`, say so in one line, then invoke `factory:verify` with the Skill tool. |
| `blocked` | `ledger block "<n> issue(s) blocked; first: #<n>: <action>"`, then report a table of the blocked and skipped issues: number, phase, reason, and the action that unblocks it ([failure-policy.md](references/failure-policy.md)). Merged issues stay merged. Stop: this is a reported failure, not a question. |
| `interrupted` | The budget ran out (or an agent hit a usage limit). Report what merged and what's left, and run `build-plan.mjs` once more, without arguments, to read `budget`: say how many calls are left ("about" when `usedIsExact` is false). If its `budget` check fails, give its `fix`, the one command that allows more. Otherwise say that `/factory:build` (or `/factory:resume`) carries on from GitHub. Stop. Don't relaunch in the same session. |
| `failed` | `ledger block "<error>"` and report it: usually a dependency cycle, fixed by editing the issues' Depends on sections. Stop. |

Always list `newIssues`, the needs the agents found and filed as `factory:planned` instead of
building: they go in the release dossier, not this build.

## Resuming

Nothing here depends on this session. If it closes mid-run, `/factory:resume` brings you back to
step 1: `build-plan.mjs` reads what merged from GitHub, carries on issues whose PR is open from
review, and skips everything that's done. The cut-off run is recorded as `interrupted` when the
next `run-start build` begins. Issues it blocked stay blocked: step 1 passes them to the workflow,
which reports them and ends `blocked`, as the cut-off run would have.

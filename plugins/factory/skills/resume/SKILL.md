---
name: resume
description: Picks the factory pipeline up where it left off - rebuilds the ledger from GitHub, then hands off to whatever runs the next step. Use when the user runs /factory:resume or asks to carry on with the factory product, or after a session or factory run was interrupted.
allowed-tools: Bash(node:*)
---

# Resume the factory

Report and act. Never ask the user a question in this skill.

Run each command below with the Bash tool (not PowerShell), exactly as written, on its own, with
nothing appended such as `echo $?`: the tool result already shows a non-zero exit code. Don't answer from a factory summary already in the
conversation; it may be out of date.

## 1. Rebuild the ledger from GitHub

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" rebuild
```

| Exit | Meaning                                                                    | Then                                                                    |
| ---- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 0    | Rebuilt.                                                                   | Go on.                                                                  |
| 4    | GitHub couldn't be read, so nothing changed.                               | Go on with the local ledger, and say once that it may be out of date.   |
| 5    | Another factory run holds the ledger.                                      | Say so and stop.                                                        |
| 1    | Not a factory product yet, its PR that adds the factory isn't merged, or it can't tell which platforms the repo has. | Pass on its message, with any link in it, and stop. |

Never add `--new` or `--platforms` yourself. Starting a product is `/factory:start`'s job.

## 2. Read the next step

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs" --json --offline
```

It's offline because step 1 has just read GitHub. If it prints an
`error`, pass that on and stop. If it prints `next`, go on, whatever the exit code: a sandbox can
make a command that worked exit 1.

## 3. Hand off

Act on the JSON, in this order:

1. **`stage` is `blocked`**: before you call another tool, show `next.text` and the whole address in `next.url`
   (`https://…`, not just the issue's number): the next skill's report may not repeat it. The fix is the user's. Then look
   at `retry`, the command that reruns the stage the block interrupted, which checks its own
   preconditions first. If `retry.available` is true, hand off to it (below) so it can carry on
   or report the block again. If not, say that `retry.command` arrives with task
   `retry.availableFrom`. Stop.
2. **`next.who` is `you`**: show `next.text` and `next.url`. At gate 1, if step 1 read GitHub
   (exit 0), say so in one line and invoke `factory:start` with the Skill tool and the argument
   `--wait`, so this session wakes when the spec PR is merged or commented on. At gate 2 likewise,
   but invoke `factory:verify`, which waits for the release PR. If GitHub couldn't be read, say to run
   `/factory:resume` again once it can. At any other stage, stop.
3. **`next.who` is `nobody`**: show `next.text` and stop.
4. **`next.available` is true**: say in one line what you're handing off to, then invoke
   `next.skill` with the Skill tool, passing `next.args` as its arguments. That skill takes over
   from here.
5. **`next.available` is false**: this version of the plugin doesn't have that command yet. Say
   what the next step is (`next.text`), and that `next.command` arrives with task
   `next.availableFrom`. Stop.

| Stage               | Hands off to                                                      |
| ------------------- | ----------------------------------------------------------------- |
| `define`            | `/factory:start --continue`                                       |
| `gate1`             | Reports the spec PR link, then `/factory:start --wait`. A draft: `/factory:start --continue`. Merged: `/factory:start --wait`, which readies its issues |
| `build`             | `/factory:build`, which picks up only the remaining issues        |
| `verify`            | `/factory:verify`                                                 |
| `gate2`             | Reports the release PR link, then `/factory:verify`, which waits. Merged: `/factory:verify`, which watches the release |
| `blocked`           | Shows the reason and the one action that unblocks it              |
| `released`, `operate` | Nothing: support runs in the scheduled cloud tasks. Says how to add a feature |

Unless you handed off, end with one sentence giving the stage and the next step. No questions,
and no list of options.

The stages and the skills each one runs are in [pipeline.md](../_shared/pipeline.md).

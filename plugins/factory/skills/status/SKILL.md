---
name: status
description: Shows where this factory product is in the pipeline - its stage, both gates, issue counts, recent runs and the one next action. Use when the user asks for the factory status or progress, asks what happens next with the product, or runs /factory:status.
allowed-tools: Bash(node:*)
---

# Factory status

Run the status script and show its output to the user unchanged, in a code block:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs"
```

- Always run it, even when a short factory summary is already in this conversation (the one the
  session starts with). That summary leaves out the gates, GitHub and the runs, and may be out
  of date.
- Use the Bash tool (not PowerShell), and run the command exactly as written, with nothing
  added such as `echo $?`: the tool result already shows a non-zero exit code.
- The script is read-only and is the whole answer. Don't run other commands to check or add to
  its figures.
- If it says it couldn't check GitHub, keep that line: everything else still comes from the
  ledger.
- If it says there is no ledger, pass that on (it names `/factory:resume` and `/factory:start`)
  and stop.
- In a repo that the factory is being added to, it says how far that is, from GitHub. That's the whole answer too.
- After the code block, add at most one sentence. When the next action is the user's (a gate to
  merge, or a block to fix), repeat it with its link. Don't end with a question.

The stages and what each runs are in [pipeline.md](../_shared/pipeline.md).

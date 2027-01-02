---
tags: [define]
max_turns: 8
allowed_tools: [Skill, Read]
---

This is a dry run of `/factory:start "Add due dates to tasks"`, so don't run or change anything: load the
`factory:start` skill and the reference file it sends you to, and use these facts in place of the commands'
output:

- The session started in the product repo, acme/demo. `.factory/hooks/guard.mjs` is in it, and the guard is on.
- `ledger.mjs rebuild` prints `ledger rebuilt from GitHub: stage released, 9 issue(s)`, exit 0.
- `ledger.mjs new-cycle` prints `stage: gate1, with both gates open again`, exit 0.
- No issue is blocked. The request, the spec and the code leave nothing open, and the user has said yes to
  your restatement of the feature.
- `spec/cycles/` holds only `v1`, which has no `setup.json`: the product is from before the factory kept one.

Answer with every step you would run, from the first command to the wait for Gate 1, in order, one line each,
with the exact script, command or agent (its `subagent_type`) each one uses. Don't ask anything.

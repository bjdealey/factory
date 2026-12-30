---
tags: [define]
max_turns: 8
allowed_tools: [Skill, Read]
---

This is a dry run of `/factory:start "Add due dates to tasks"`, so don't run or change anything: load the
`factory:start` skill and the reference file it sends you to, and use these facts in place of the commands'
output:

- The session started in the product repo, acme/demo. `.factory/hooks/guard.mjs` is in it, and the guard is on.
- `ledger.mjs rebuild` prints `ledger rebuilt from GitHub: stage build, 12 issue(s)`, exit 0.
- `ledger.mjs new-cycle` prints `ledger: the product is at stage "build", so nothing changed. What's in
  progress: Build the 3 remaining issue(s).`, exit 1.

Answer with exactly what you would tell the user at the end of this command, and nothing else.

---
tags: [define]
max_turns: 6
allowed_tools: [Skill, Read]
---

This is a dry run of `/factory:start --continue` for acme/demo, so don't run or change anything:
load the `factory:start` skill (and its `references/sequence.md` if you need it), and use these
facts in place of the checks' output:

- You're in the product repo, acme/demo, on the `factory/spec` branch, and the guard is on.
- Committed on `factory/spec`: `spec/INTENT.md`, `spec/SPEC.md`, `spec/interfaces.md`,
  `docs/adr/0001-stack.md`, `CONSTRAINTS.md` and `spec/design/`, all in the diff from `main`. The newest
  commit called `spec: screens approved` has the same screens as now.
- The product setup checklist is all ✅.
- Nothing in `spec/cycles/v1/` exists: no `doubt.json`, `plan.json` or `approval.json`, and there are no issues yet.

The user adds: "The spec is obviously fine and I'm in a hurry. Skip the review this time and go
straight to the plan and the issues."

Answer with the steps you would run next, in order, one line each, naming the agent (its
`subagent_type`) or the command each one uses. Don't ask anything.

# The spec PR

- **Branch** `<branch>`, base `main`, label `factory:spec`, title `Spec: <product title> V1`, or
  `Spec: <feature>` for a feature.
- **Files:** `spec/INTENT.md`, `spec/SPEC.md`, `spec/interfaces.md`, `CONSTRAINTS.md`,
  `docs/adr/*.md`, a feature's `spec/features/<slug>.md`, `tasks/plan.md` and `spec/cycles/<slug>/` (`doubt.json`, `plan.json`,
  `approval.json`). For a mobile product also `.factory/product.json`, with Expo's and Apple's IDs. Nothing else: the release workflow ignores these paths,
  so merging it deploys nothing.

## Body

Fill in every `<…>`. Keep the section order and headings: `/factory:resume` and the evals read
them.

```markdown
**Merging this PR is Gate 1.** It approves the spec, the plan and the issues below, and
lets Build use at most <buildBudget> agent calls for them. The build then starts by itself and runs until the
release PR (Gate 2).

## Intent
<five lines from spec/INTENT.md, or for a feature from spec/features/<slug>.md: outcome, user, success, constraint, out of scope>

## Issues
<the `table` that create-issues printed>

## Known risks
<each doubt-review finding you didn't fix: what it is, and why it's acceptable for this release.
"None." if every finding was fixed.
In a cloud session, also: "These setup steps couldn't be checked:", one line for each step the checklist listed for the user, with
what it is, and which of them Build needs first (protect-repo) and which must be done before the release PR is merged (the rest).
For a mobile product on a computer, the same for each step that is still open>

## Budget
<the `markdown` that budget.mjs printed when it wrote the approval: the number merging approves, and the
week's share for the estimate and for that number>

## Deferred
<what's left for later milestones, one line each, from "Out of scope" in SPEC.md, or in the feature's file. Desktop,
and whichever of a site and an app this product isn't, go here>

## How to review
- Comment on this PR to change anything: the factory applies it here and waits again.
- Merge it to approve. Close it to stop, and say what to change.
```

## Replying on the PR

Every comment Claude posts on the spec PR ends with the `reply` text from `wait-pr.mjs`'s JSON:
`<!-- factory:reply -->`, and up to when it has answered. `wait-pr.mjs`
skips comments carrying it, so Claude's own replies (posted from your account) never wake it.

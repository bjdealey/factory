# The spec PR

- **Branch** `<branch>`, base `main`, label `factory:spec`, title `Spec: <product title> V1`, or
  `Spec: <feature>` for a feature.
- **Files:** `spec/INTENT.md`, `spec/SPEC.md`, `spec/interfaces.md`, `CONSTRAINTS.md`,
  `docs/adr/*.md`, a feature's `spec/features/<slug>.md`, `tasks/plan.md` and `spec/cycles/<slug>/` (`doubt.json`, `plan.json`,
  `approval.json`). For a mobile product also `.factory/product.json`, with Expo's and Apple's IDs, and for an extension with a feature's new sites
  and permissions. Nothing else: the release workflow ignores these paths,
  so merging it deploys nothing.

## An extension: what it can reach comes first

For a product with the platform `extension`, the first spec PR and every later one, the body starts with what this prints, above
"Merging this PR is Gate 1". Run it in the product repo, on `<branch>`, once everything is committed **and pushed**: it lists what GitHub
has on that branch, since that is what merging approves.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/extension-access.mjs"
```

- Put its lines in unchanged, all of them. Never write or mend that list by hand: it's what the owner approves.
- On exit 1 it printed no list. Put right what it says and run it again. Until it prints one, the PR stays a draft, or isn't opened.
- **When a comment changes the sites or the permissions**, change them in `.factory/product.json`, commit, push, run it again and put the new lines in the
  body, before the wait starts again.

A web or mobile product's body has no such part.

## Body

Fill in every `<…>`. Keep the section order and headings: `/factory:resume` and the evals read
them.

```markdown
**Merging this PR is Gate 1.** It approves the spec, the plan and the issues below, and
lets Build use at most <buildBudget> agent calls for them. The build then starts by itself and runs until the
release PR (Gate 2).

## Intent
<five lines from spec/INTENT.md, or for a feature from spec/features/<slug>.md: outcome, user, success, constraint, out of scope>

## Decided for you
You weren't asked about these. To change one, comment on this PR.
<one line each, in plain words, for what was settled without a question: storage, libraries, structure, limits and names. They're under the same
heading in spec/INTENT.md, or in the feature's file. Check them against the spec, the constraints, the interfaces, the ADRs
and "Assumptions" in tasks/plan.md, and add what's missing.
"None." if there are none>

## Issues
<the `table` that create-issues printed>

<the `removes` that budget.mjs printed when it wrote the approval, unchanged and with its heading "Tests this removes": it's what the
owner approves. Leave it out when nothing is removed: budget.mjs then prints no `removes`>

## Known risks
<each doubt-review finding you didn't fix: what it is, and why it's acceptable for this release.
"None." if every finding was fixed.
When `spec/design/reference.json` has a `why` beside its `source`, also: "The look:", and that `why`, in plain words: no real screen could be
reached, the rebuild of one didn't match, or the look is the product's own
In a cloud session, also: "These setup steps couldn't be checked:", one line for each step the checklist listed for the user, with
what it is, and which of them Build needs first (protect-repo) and which must be done before the release PR is merged (the rest).
For a mobile product on a computer, the same for each step that is still open>

## Budget
<the `markdown` that budget.mjs printed when it wrote the approval: the number merging approves, and the
week's share for the estimate and for that number>

## Deferred
<what's left for later milestones, one line each, from "Out of scope" in SPEC.md, or in the feature's file. Desktop,
and whichever of a site, an app and an extension this product isn't, go here>

## How to review
- Comment on this PR to change anything: the factory applies it here and waits again.
- Merge it to approve. Close it to stop, and say what to change.
```

## Replying on the PR

Every comment Claude posts on the spec PR ends with the `reply` text from `wait-pr.mjs`'s JSON:
`<!-- factory:reply -->`, and up to when it has answered. `wait-pr.mjs`
skips comments carrying it, so Claude's own replies (posted from your account) never wake it.

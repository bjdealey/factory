# The spec PR

- **Branch** `<branch>`, base `main`, label `factory:spec`, title `Spec: <product title> V1`, or
  `Spec: <feature>` for a feature.
- **Files:** `spec/INTENT.md`, `spec/SPEC.md`, `spec/interfaces.md`, `CONSTRAINTS.md`,
  `spec/design/`, `docs/adr/*.md`, a feature's `spec/features/<slug>.md`, `tasks/plan.md` and `spec/cycles/<slug>/` (`doubt.json`, `plan.json`,
  `approval.json`, `setup.json`). For a mobile product also `.factory/product.json`, with Expo's and Apple's IDs, and for an extension with a feature's new sites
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

## The screens

For a product with a `spec/design/`, run this in the product repo, on `<branch>`, once everything is committed **and pushed**:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/design-pictures.mjs"
```

It prints the part "How it looks", with the picture of each screen that this PR draws or changes. Put it in unchanged, and never write an address yourself: these have the
commit in them, so they still work when the branch is gone. On exit 1 put right what it says and run it again. On exit 4 run it once more, and if it fails again leave the PR a
draft and say why. Without a browser there are no pictures: then the part is its heading and "The pictures aren't made yet.", and the PR is a draft.

**When a comment changes a screen:**

1. Make the PR a draft, so that it can't be merged with screens that nobody said yes to: `gh.mjs pr ready <number> --undo`. If GitHub refuses that, ask the user not to merge it yet.
2. Apply **everything** that the comments ask for, and not only the look: the pages, with the formatting, pictures and new critic of [design.md](design.md), and also the spec, the plan, the issues,
   `approval.json` and the PR body, with its new "How it looks". Commit and push it all. The reply below counts the comments as dealt with, so what isn't done by then is lost if the session ends.
3. Only then ask, in the conversation and in the one reply on the PR: what changed, the pictures that `design-pictures.mjs` prints, and the question. It ends with the JSON's `reply` text.
4. **Start the wait again** with `--since`, as in step 12, and end your turn. It waits on a draft too, and a yes on the PR wakes nobody without it. A yes in a comment that it reports
   counts like one in the conversation, if it came after the last change to the pages.
5. On the yes, record it as design.md says and push. Once `check-design.mjs` exits 0, and `--record` too, as in step 11 of the skill, mark the PR ready: `gh.mjs pr ready <number>`. Answer a yes that came on the PR there, and start the wait again.

## Body

Fill in every `<…>`. Keep the section order and headings: `/factory:resume` and the evals read
them.

```markdown
**Merging this PR is Gate 1.** It approves the spec, the plan and the issues below, and
lets Build use at most <buildBudget> agent calls for them. The build then starts by itself and runs until the
release PR (Gate 2).

## Intent
<five lines from spec/INTENT.md, or for a feature from spec/features/<slug>.md: outcome, user, success, constraint, out of scope>

<what design-pictures.mjs printed, unchanged and with its heading "How it looks". Leave it out when it printed nothing>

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
reached, the rebuild of one didn't match, or the look is the product's own.
For a new product also: "The name:", and what "Not checked" says under "Name" in spec/INTENT.md>

## Setup
<from the last `setup-check.mjs --record`. Leave this part out for a product that was released and has no record.
While a step is left to do: "Not finished yet, so this PR is a draft."
Then one line for each step in `waiting`:
- **<the step, in plain words>** (`<id>`) waits for <`waitsFor`>. It's done when <`see`, in plain words>.
  For one with `gives`, add: "Then send Claude <the value, in plain words>. If this PR has merged by then, that takes one more PR for you to merge."
Above the lines: "These must be done before the release can go out:". If none waits: "Everything that the release needs is set up."
If a state is `confirmed`, end with: "Steps that no command could check are recorded on your word, or for Claude's own steps on what it saw.">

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

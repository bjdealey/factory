# Task issue format (v1)

The interface between Define, which writes task issues, and Build and Verify, which read them
(SPEC-define, "Issue format"). `scripts/create-issues.mjs` writes it from the planner's plan JSON
(`plan.schema.json`); `parseTaskIssue` in `scripts/lib/task-issue.mjs` reads it back. Change both,
and this file, together.

```markdown
<!-- factory:task v1 key=compiler-parse cycle=v1 -->
## Goal
One sentence a reviewer can check.

## Acceptance criteria
- [ ] Testable statement 1
- [ ] Testable statement 2

## Verify
`pnpm exec vitest run --passWithNoTests=false apps/web/src/compiler/parse.test.ts`

## Likely files
- apps/web/src/compiler/parse.ts
- apps/web/src/compiler/parse.test.ts

## Spec
spec/SPEC.md#compiler-input

## Depends on
#12, #14

## Risk
medium: new module boundary between compiler and exporter

## Screens
- shortlist
  - first-use: spec/design/shortlist.first-use.html, spec/design/shortlist.first-use.png
  - in-use: spec/design/shortlist.html, spec/design/shortlist.png

## Controls
- shortlist.example: opens an example listing
- shortlist.open: opens the listing

## Tests it removes
- apps/web/src/list.test.tsx, the test "sorts by price": the list is replaced
- apps/web/src/filters.test.tsx, the whole file: nothing filters any more
```

## Rules

- **Marker:** the first line. `key` is the planner's name for the task, and `cycle` the slug of the
  feature that planned it. An issue without `cycle` belongs to `v1`, the product's first cycle.
  Re-running `create-issues` reuses an open `factory:planned` issue with the same key and cycle
  instead of creating a second one, and brings its title, its text and its risk and area labels in line with the plan, unless it's closed or Build may
  have begun it. Lines that this replaces are named in `warnings`, so a change belongs in the plan, and not in the issue. The cycle decides nothing else: Build takes what's labelled
  `factory:ready`.
  An issue that takes out something drawn, because the owner asked for it on the release PR, also has `drops=<screen>.<control>,<screen>.<control>` and then
  `comment=<the address of that comment>`, in that order, at the marker's end. The names are as the design has them, in the same capitals. `verify-plan.mjs` reads both with `taskDrops`.
- **Acceptance criteria:** none names a path in `spec/` outside `spec/design/`, since Build may not
  change the approved spec.
- **Verify:** one command, in backticks; a fenced `sh` block if the command itself contains a
  backtick. Build runs it to decide the issue is done. It names no path in `spec/`.
- **Likely files:** at most 5. A plan with more for one issue is rejected with a message to split
  it. So is one with a file, or a folder, that `PROTECTED` in `scripts/lib/constraint-check.mjs`
  matches.
- **Depends on:** issue numbers, or `none`. Dependencies form a DAG; `create-issues` checks for
  cycles before creating anything, and creates issues in dependency order.
- **Risk:** `low`, `medium` or `high`, a colon, then the reason, following
  [the risk rubric](../skills/start/references/risk-rubric.md).
- **Screens:** only when the plan's issue has `screens`. Each is an id in the product's
  `spec/design/screens.json`, with the page and the pictures of each state that has one: a light
  picture, and a dark one when the design has `dark`. A plan that names any other screen is rejected, and
  so is one that names a screen when that file is missing or can't be read.
  A plan that leaves out a screen which this cycle draws or changes, compared with `origin/main`, is rejected too, and so is one when that can't be read.
- **Controls:** comes with "Screens". Each control of those screens, by its full name, `<screen>.<id>`, and what it does, from their pages.
- **Tests it removes:** only when the plan's issue has `removesTests`: the file, the test's name as
  written in it or the whole file (`"test": null`), and why. The file must be a test that is in the repo,
  named by its path from the root, and not a protected one.
- **These three come last.** `parseTaskIssue` doesn't return them, and reads the rest as if they weren't there.
- **Labels:** `factory:task`, `factory:planned` (becomes `factory:ready` at gate 1), `risk:<level>`
  and one `area:<web|api|mobile|extension|shared>` per area.

Issues written by hand through the repo's issue form (`.github/ISSUE_TEMPLATE/task.yml`) have
`###` headings and no marker; `parseTaskIssue` reads those too.

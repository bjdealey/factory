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
```

## Rules

- **Marker:** the first line. `key` is the planner's name for the task, and `cycle` the slug of the
  feature that planned it. An issue without `cycle` belongs to `v1`, the product's first cycle.
  Re-running `create-issues` reuses an open `factory:planned` issue with the same key and cycle
  instead of creating a second one. The cycle decides nothing else: Build takes what's labelled
  `factory:ready`.
- **Verify:** one command, in backticks; a fenced `sh` block if the command itself contains a
  backtick. Build runs it to decide the issue is done.
- **Likely files:** at most 5. A plan with more for one issue is rejected with a message to split
  it.
- **Depends on:** issue numbers, or `none`. Dependencies form a DAG; `create-issues` checks for
  cycles before creating anything, and creates issues in dependency order.
- **Risk:** `low`, `medium` or `high`, a colon, then the reason, following
  [the risk rubric](../skills/start/references/risk-rubric.md).
- **Labels:** `factory:task`, `factory:planned` (becomes `factory:ready` at gate 1), `risk:<level>`
  and one `area:<web|api|mobile|extension|shared>` per area.

Issues written by hand through the repo's issue form (`.github/ISSUE_TEMPLATE/task.yml`) have
`###` headings and no marker; `parseTaskIssue` reads those too.

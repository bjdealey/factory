# The plan JSON

The planner writes the task list as JSON, not as issues: `scripts/create-issues.mjs` checks it and
creates the issues. The schema is `schemas/plan.schema.json`; the issue body it becomes is
described in `schemas/task-issue.md`.

```json
{
  "issues": [
    {
      "key": "compiler-parse",
      "title": "Parse a component file into the screen model",
      "goal": "A .tsx component file becomes a ScreenModel the editor can render.",
      "acceptance": [
        "parse() returns a ScreenModel for each fixture in tests/fixtures/components",
        "a file with a syntax error returns a ParseError naming the line"
      ],
      "verify": "pnpm exec vitest run --passWithNoTests=false apps/web/src/compiler/parse.test.ts",
      "likelyFiles": ["apps/web/src/compiler/parse.ts", "apps/web/src/compiler/parse.test.ts"],
      "spec": "spec/SPEC.md#compiler-input",
      "dependsOn": ["screen-model"],
      "risk": "medium",
      "riskReason": "new compiler module",
      "areas": ["web"]
    }
  ]
}
```

## Rules for each issue

- **key:** lowercase words joined by hyphens, unique in the plan. `dependsOn` lists keys.
- **One vertical slice:** something a user or another issue can use when it's done. Never "all
  the models", then "all the endpoints".
- **Small:** at most 5 likely files, one focused session. Over that, split it. An issue whose
  title needs "and" is usually two.
- **Acceptance:** 1–5 statements a test or a person can check. No "works well", "is clean".
- **Verify:** the one command that proves it, scoped to the issue's tests. It must fail when it finds no test to
  run, which `--passWithNoTests=false` sees to: the product's own `test` scripts pass then.
  - Web, api and shared code: `pnpm exec vitest run --passWithNoTests=false <file>`, with the path from the root.
  - The app: `pnpm --filter ./apps/mobile exec jest --passWithNoTests=false <file>`, with the path from `apps/mobile`.
  - End to end, on the web: `pnpm e2e -- <spec>`.
  - An extension's code: Vitest, as for the web, with a file in `apps/extension/src/`. Its flow, by its file's name in `apps/extension/e2e/`:
    `pnpm build && pnpm e2e -- <flow>`.
- **spec:** the section of `spec/SPEC.md` (or `spec/interfaces.md`) it implements, as a path and
  an anchor.
- **Risk:** from [the risk rubric](risk-rubric.md), with the reason in a few words.
- **Nothing that Build may not do:** a likely file is never one that the constraint check protects (the spec, the
  constraints, the factory's own files), and no criterion or Verify command names a path in `spec/`. A criterion may
  name one in `spec/design/`.
- **screens:** the ids, from `spec/design/screens.json`, of the screens that the issue makes or changes: `["shortlist"]`. The issue then shows their pages and pictures, and
  lists their controls with what each does. Every screen that this cycle draws or changes is in at least one issue, and every state and control of it is made by one that has it:
  when several issues share a screen, the criteria of each say which states and controls are its own. Leave the field out when there are none.
- **removesTests:** only when an issue has to remove a test or take assertions out of one, such as when what it tests
  goes away. Find those tests before you plan it, and list each one: `{ "file": "<path from the root>", "test": "<its
  name as written in the file, or null for the whole file>", "why": "<a few words>" }`. Build may not remove a test
  that isn't listed, so the issue would be blocked.
- **areas:** `web`, `api`, `mobile`, `extension` and/or `shared`, from the likely files' folders.

## Order

List issues in the order you'd build them. `create-issues` keeps that order wherever the
dependencies allow, and refuses a plan whose dependencies form a cycle.

Put the riskiest slice early (fail fast), and the first issue should leave a deployable app: the
template already runs, so start from it.

## Checking it

```bash
node "<plugin>/scripts/create-issues.mjs" --plan spec/cycles/<slug>/plan.json --check
```

`<plugin>` is the factory plugin's folder. Exit 0 prints the build order. Exit 1 prints `problems`: fix each one and check again.

# Review panel by risk

Each issue's `risk:` label (set by the planner with the
[risk rubric](../../start/references/risk-rubric.md)) decides who reviews its PR. Reviewers run
in parallel; each is the `factory:reviewer` agent with its model set per call.

| Risk | Reviewers (model: skills) |
| --- | --- |
| low | Sonnet: `agent-skills:code-review-and-quality`, `agent-skills:code-simplification` |
| medium | the low reviewer, plus Sonnet: `agent-skills:security-and-hardening` |
| high | **Opus lead**: `agent-skills:code-review-and-quality`, `agent-skills:constraint-driven-development`; Sonnet: `agent-skills:security-and-hardening`; Sonnet: `agent-skills:performance-optimization`; plus Sonnet: `agent-skills:accessibility-engineering` for `area:web` and `area:mobile` issues |

An issue without a valid risk label is reviewed as high.

## The constraint check

Every reviewer runs `node "<plugin>/scripts/constraint-check.mjs" --pr <n>` first, and the fixer runs
it again just before merging. Each finding is **blocking**:

| Rule | What it catches |
| --- | --- |
| `suppression` | an added `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error` or `eslint-disable` |
| `skipped-test` | `.skip`, `.only`, `.todo`, `.failing`, `xit`, `fit`, `fdescribe`, `test.fixme` or `skip: true`, or a mobile flow losing its tag `smoke` |
| `removed-assertion` | a test or a mobile flow losing more assertions than it gains, or a flow's assertion moved into another step |
| `deleted-test` | a deleted test file, one moved to where it no longer runs, or one losing more tests than it gains |
| `stub` | "not implemented", a TODO to implement, or a stub left in source |
| `lowered-threshold` | a coverage or other threshold lowered or removed, or a warning limit raised |
| `protected-path` | any change to `.claude/`, `.factory/hooks/`, `.github/workflows/release*.yml`, `.github/workflows/sentry-issues.yml`, `.github/workflows/mobile-preview.yml`, `apps/mobile/scripts/preview-report.*`, `apps/mobile/src/factory/`, `.factory/product.json`, `eas.json`, `spec/` or `CONSTRAINTS.md` |

## Weighing findings

- **Blocking:** an acceptance criterion not met; a bug; a security, data-loss or accessibility
  problem; a test that doesn't test what it claims; work outside the issue's scope; anything the
  constraint check found.
- **Nit:** style, naming and small improvements. Nits never block a merge.

# Constraints

Every change in this repo respects these. A change that can't is blocked and explained.

## Platform

- Node.js 22 or later, on Linux, macOS and Windows. Git 2.38 or later.
- No runtime dependencies in `plugins/factory/`. Files in `guard/` import nothing outside it.

## Quality bar

- `npm test`, `npm run lint` and `npm run typecheck` pass on Linux and Windows.
- No new suppression (`@ts-ignore`, `@ts-expect-error`, `eslint-disable`), skipped test or removed
  assertion. A test changes only when the spec changes what it asserts.
- No case in `tests/guard/cases.json` is removed or gets a weaker verdict.

## Speed

- The guard answers in under 15 seconds, its hook timeout, and makes no new network call.
- The quality gate decides whether to run within 2 seconds, before it starts the check.

## Security

- The repo is public: no secrets, tokens, account values or Railway addresses in code, tests, issues
  or PRs.
- Only the owner merges into `main`.

## Cost

- One cycle uses at most 30% of a week's agent calls, as `budget.mjs` estimates them.

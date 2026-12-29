# ADR 3: Translate GitHub commands to REST in one place

**Status:** proposed, cycle 2

## Context

Cloud sessions refuse GraphQL, which most `gh pr`, `gh issue` and `gh release` commands use. About 50
calls in the scripts depend on them, with tests that stub `gh` by its arguments.

## Decision

`lib/gh.mjs` sends those commands to a translator in cloud sessions only. Callers don't change.

## Alternatives

- **REST everywhere.** One path to test, but it changes every local run and every stub at once, for
  users who have no problem.
- **Rewrite each call.** The same 50 changes, with the cloud's rules spread across 20 files.
- **A GitHub MCP server.** Scripts can't call it.

## Consequences

Two paths can drift. A test compares the shapes, and another fails when a script uses a command the
translator lacks.

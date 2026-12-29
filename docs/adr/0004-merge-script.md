# ADR 4: Merge through a script that can only reach `develop`

**Status:** proposed, cycle 2

## Context

Build merges with `gh pr merge`, which the cloud refuses. The REST merge is blocked by the guard,
because the guard can't tell its base. So the owner merged five PRs by hand.

## Decision

`merge-pr.mjs` reads the PR and merges only into `develop`, only a commit whose `ci` passed
and that has no failed or unfinished check. Agents use
it everywhere. `merge-bump.mjs` already works this way for version PRs.

## Alternatives

- **Let the guard allow REST merges after looking up the base.** The guard would get a new way to say
  yes to a merge, in a hook copied into every product. A script has one job and full tests.
- **Merge only from the owner's computer.** That is today's fault.

## Consequences

The guard doesn't inspect what a script does, so the script itself must hold the line. Its refusals are
tested, and `main` stays protected by its ruleset too. Nothing stops an agent from writing its own
script, which was already so.

# ADR 5: Gate 1 approves the build's agent calls

**Status:** proposed, cycle 2

## Context

A fixed 160 calls a run stopped the pilot partway through a plan the owner had approved, estimate
included. Raising the constant only moves the point where that happens.

## Decision

The spec PR states a number, 1.5 times Build's estimate, and merging approves it. The number
is in a file on `main`, so an agent can't raise it. Build spends up to it without asking, and stops
there. Each run is recorded on the spec PR, because a cloud session's own ledger can disappear. The 1.5 is what the pilot used against its estimate (401 to 274).

## Alternatives

- **No limit.** A fault could use up the owner's week.
- **The number in the PR's body.** Agents can edit PR bodies, after the approval too.
- **Restart automatically after each 160.** The same spending, with no approved total.

## Consequences

The owner sees a real ceiling once, before the build. A cycle that needs more stops and asks.
A run that is cut off can only be charged an estimate, so the ceiling is approximate after one. Products
approved before 0.11.0 have no number, so they keep 160.

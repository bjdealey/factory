# ADR 6: The spec PR carries the cycle's approval and its state

**Status:** proposed, cycle 2

## Context

Gate 1 readies every open `factory:planned` issue. After a release those include ideas the agents parked
for later, so a second cycle would build them without approval. A cloud session can also vanish at any
point, and the next one knows only what GitHub shows.

## Decision

A feature's spec PR is opened as a draft at the start of Define, so its state on GitHub is the cycle's
state: draft, ready, merged or closed. A file in it lists the approved issues and budget, and is read
from the merge commit on `main`.

## Alternatives

- **A label or milestone per cycle, or a marker in the PR's body.** All can be edited after the
  approval, by agents too. `main` can't.
- **Finding a spec branch that has no PR.** It can't tell a dropped feature from a paused one, and the
  cloud can't delete the branch.
- **The spec on `develop` instead of `main`.** The guard protects only `main`, so Claude could then
  pass Gate 1 itself.
- **The ledger stage `define`.** During it the guard lets Claude edit a product's Claude settings, which
  is only meant for a product that isn't live yet.

## Consequences

A draft can't be merged by accident. If the cloud can't mark it ready, the owner presses the button. An
old spec PR on a released product has no approval file, and needs a new one.

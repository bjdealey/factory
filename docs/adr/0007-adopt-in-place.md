# ADR 7: Add the factory beside existing code, moving nothing

**Status:** proposed, cycle 3

## Context

The owner wants the factory to convert an existing repo. The first one, `pocket-music-player`, serves a
live site from its root, so moving its files into a folder would take the site down.

## Decision

`adopt-repo.mjs` adds the factory's files around the existing ones. Four files that hold lists or fields
are merged. Any other collision is refused. The factory's own checks skip the existing code. It arrives as
one PR that the owner merges.

## Alternatives

- **Move existing code into `original/`.** Cleaner, but it breaks sites, workflows and links.
- **A new repo with a copy.** The owner chose against it, and the cloud can't create one with its rules.
- **Commit to `main` directly.** Nothing reaches `main` without the owner.

## Consequences

The repo's root holds two things until the owner removes the old code. Build can't, because it may not delete tests. A repo with, say,
its own `ci.yml` or `apps/` folder is refused until the owner changes it. A script such as `test` gets a new name, which a host
outside GitHub may notice, so the PR lists them. The adoption PR is a third merge for the owner,
once per product. It approves no spec, issue or budget, so it isn't a gate.

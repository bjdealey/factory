# ADR 15: The release PR is a draft until it may be merged

**Status:** proposed, cycle 5

## Context

The owner was told that a release was ready and then to hold off, and merged it in between. On another product the release PR was open and green while the accounts that it needed didn't exist.

## Decision

It opens as a draft, and one script marks it ready, after reading the checks, the head and the open setup steps from GitHub. Setup steps that wait for others are boxes that the owner ticks.

## Alternatives

- **Opening it only when all is done.** Its checks run only once it's open.
- **Asking the owner to wait.** That's what failed.

## Consequences

The button means what it says. If GitHub won't mark the PR ready from a cloud session, the owner presses "Ready for review", and the session says so. A tick is the owner's word, not a check. When someone else merges into `develop` with no session open, the PR stays ready until the next session sees it.

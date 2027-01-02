# ADR 17: Removing a test is approved by name

**Status:** proposed, cycle 5

## Context

The constraint check refuses every removed test, which is right until a feature replaces a screen. Then the approved plan asks for what Build may not do, and the issue blocks.

## Decision

The plan names each test that an issue removes. Merging the spec PR approves that list as part of `approval.json`, which is read from the merge commit on `main`. The check allows those, for that issue, and nothing else, in review as well as at the merge.

## Alternatives

- **Letting the reviewer decide.** An agent would then judge its own side's removals.
- **Keeping old tests until the owner removes them.** That's the extra merge this cycle is about.

## Consequences

The bar can go down only where the owner saw it named. A test that turns out to need removing later still blocks.

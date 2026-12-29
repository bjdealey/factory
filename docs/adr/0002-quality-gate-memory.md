# ADR 2: the quality gate remembers failures it gave up on

**Status:** proposed, decided by merging the spec PR

## Context

The gate already lets a stop through after 3 blocks. It forgets that at the next turn, so a test that
can't pass on this machine costs 4 full checks every turn.

## Decision

Remember the names of the failing tests it gave up on, per branch, and don't block for them again.

## Consequences

- **This is weaker than today in one way:** a real regression that has failed 3 times isn't blocked at
  later stops. A remembered test that starts failing for a new reason isn't caught either. CI still
  runs it, and nothing merges into `develop` through Build until CI is green.
- Claude could reach that state by failing 3 times on purpose. That is already true today for one
  turn. The message always says so. The ledger records it only where there is one, which excludes cloud
  sessions.

## Rejected

- **Compare with the base branch:** needs a second checkout and doubles the cost of each check.
- **Ask CI:** the gate must work offline.
- **A list of tests to ignore:** someone has to keep it, and it would be a way to skip tests.

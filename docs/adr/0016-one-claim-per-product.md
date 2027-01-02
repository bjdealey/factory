# ADR 16: A run claims the product on the spec PR

**Status:** proposed, cycle 5

## Context

A build that was cut off waited hours for the owner. Another session can pick it up, and in the next cycle a scheduled cloud task will. It must never run beside a session that is still working: both would spend the budget and push to the same branches.

## Decision

A run reads the claims on the spec PR. If none is alive it posts its own, reads them back, and goes on only if its own is the earliest that is alive. GitHub gives comments their order. A claim is alive while its run hasn't ended and that run renewed it within
two hours. Other activity in the repo says nothing: posting a claim is activity too, and would keep a dead one alive. A run that wakes after losing its claim stops before its next agent or merge.

## Alternatives

- **A lock in the ledger.** It's on one machine.
- **A branch as the lock.** A cloud session may push only some branches, and can't delete them.
- **Moving every build to the cloud.** A session can't move itself, and a session that stops there stays stopped too.

## Consequences

A session that replaces one that was cut off may have to wait up to two hours. Agents that all work for two hours without one starting or merging would lose the claim, and their run then stops.

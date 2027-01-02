# ADR 14: The owner approves pages, not a description of them

**Status:** proposed, cycle 5

## Context

Two products were approved as text, built as approved, and then found to look basic or unfinished. Each needed more design work after its first release.

## Decision

Define draws each key screen, in each state that applies, as a self-contained page in `spec/design/`, with a picture of it. The owner says yes to the pictures, and merging the spec PR approves them. Build
makes the screens from the pages, and Verify compares them by what can be named.

## Alternatives

- **A design tool.** Another account, and nothing that Build or Verify can read by itself.
- **A design pass after V1.** That's what happened, and it's a second release.
- **Comparing pixels.** Real data and fonts differ, so it would fail on nothing and use up the rounds.

## Consequences

Define takes longer, and the owner sees the product before it exists. A page isn't the product's code, so a screen can still differ in ways that only a warning mentions.

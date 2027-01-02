# ADR 18: The look starts from one real screen, rebuilt and measured

**Status:** proposed, cycle 5

## Context

Screens that were drawn from a description looked generated, and asking for more polish added decoration. Studying many good screens didn't help either: they were reduced to words such as "clean cards", and the same habits filled in the rest.
On 2 January 2027 the other way was tried by hand on a released extension's popup. One real screen was measured and rebuilt until most parts were within 2 pixels. The popup's content then went into those measurements. The owner approved the result.
A critic that saw only the pictures found what the drawing session had missed: no way to start the comparison, links that were lost, and bars that nobody could read.

## Decision

Define finds one reference, rebuilds it, and goes on only when a script says that the rebuild matches. A separate agent judges the pictures before the owner sees them. Each drawn control must work in the built product.

## Alternatives

- **The owner picks the reference.** It's one more thing to ask, and the approval of the pictures already is their say.
- **Three directions to choose from.** Three times the work, for a choice that a "no" to one picture gives as well.
- **A rule book of what not to do.** It takes away mistakes and doesn't give a standard.

## Consequences

Define takes longer. Only the main screen's reference is rebuilt; the others use its measurements. A match shows that the measurements were understood, and not that the new screen is good, which is why the critic and the owner come after it.

# Intent: factory improves itself, cycle 5

- **Outcome:** after the spec PR merges, the owner isn't needed until the release PR, and that PR can be merged the moment it can be seen as ready.
- **User:** the owner of a product that the factory builds.
- **Success:** the next product needs no answer, merge or setup step from the owner between the two gates.
- **Constraint:** no gate, guard rule or quality bar gets weaker. Only the owner merges into `main`. Secrets never pass through Claude.
- **Out of scope:** new platforms, an app store release to the public, the owner's setup at other services done by Claude,
  changes to the guard, going on by itself when the session is lost (the next cycle), and redesigning products that are already released.

## Where this came from

On 2 January 2027 the owner asked for the factory to assess itself, so that it needs them only at its two gates. The records of three
products were read, and the owner approved the plan that came out of it. That exchange stands in for the interview.

What it showed:

- How a product looks was seen only at the end. Two products needed design work after their first release.
- Accounts and keys that only the owner can make were asked for after the release PR was open.
- Build stopped on work that the approved plan asked for and Build may not do.
- Verify gave up after two rounds with approved calls left.
- Questions were asked whose recommended answer was nearly always taken, and instructions came many at a time.

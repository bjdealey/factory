# The fix loop

When a check blocks, Verify doesn't stop: it sends the problem back through Build and checks
again. `scripts/fix-loop.mjs` makes every decision; the skill only follows it.

1. Each blocking finding with `fixBy: "build"` becomes an issue labelled `factory:task`,
   `factory:ready`, `factory:found-in-verify`, `risk:<level>` and `area:<area>`, in the issue
   format Build reads, with a `<!-- factory:found-in-verify loop=<n> check=<id> -->` marker.
   Running the script twice files nothing twice: an open issue with the same key is reused.
   Checks that hit the same bug each report it, so when two or more findings are for Build, the
   workflow first asks one agent to merge the ones a single change fixes. A merged finding names
   every check that saw it (`check=e2e+observability`) and is titled by the fix, not the
   symptom, since the title becomes the fix PR's title and its changelog line.
2. The skill sets the stage to `build` and invokes `/factory:build`, which builds just those
   issues (they're the only ready ones), then hands back to `/factory:verify`.
3. Verify runs every check again on the new `develop` HEAD.

**At most 2 loops for each release.** The loop number is read back from the markers on issues
created since Gate 1 or the previous release, whichever is later, so a closed session doesn't
reset it and an earlier release's loops don't count. If checks still block after loop 2, the stage
becomes `blocked`, with the first remaining finding as the reason and its issues listed.

A finding with `fixBy: "you"` blocks at once, with its `fix` as the action; any build-fixable
findings from the same run are still filed, so Build picks them up once the user has acted and
run `/factory:verify` again.

| Result                                              | Next                                           |
| --------------------------------------------------- | ---------------------------------------------- |
| Every check passed and the version bump is prepared | `release`: merge it, then open the release PR  |
| Every check passed, no version bump was prepared    | `blocked`: run Verify again                    |
| A check never answered                              | `blocked`: run `/factory:verify` again         |
| Blocking findings, loops left, all fixable by Build | `fix`: issues filed, Build runs                |
| Blocking findings, one only you can fix             | `blocked`, with build-fixable ones still filed |
| Blocking findings after 2 loops                     | `blocked`                                      |

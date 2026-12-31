# The hotfix PR body

Operate's draft PRs into `main` all carry the same sections, so you can review one in a minute.
`TRIAGE.md` (step 6) holds the template the runs fill in; these are its sections and why each is
there.

| Section                     | What it says                                                       | Why                                                        |
| --------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- |
| `Fixes #<n>`                | The issue it fixes                                                 | Merging into `main` closes the issue                       |
| `## Sentry`                 | The Sentry short ID, linked, and the trace ID of the latest event  | Where to see the error itself: it never goes into GitHub  |
| `## Root cause`             | What was wrong, in the run's own words                             | So the fix can be judged, not just the test                |
| `## How the test reproduces it` | The regression test's file and name, failing before the fix    | Every fix comes with a test that proves it                 |
| `## Risk`                   | `low`, `medium` or `high`, and why; the PR has the same `risk:` label | How carefully to review                                 |
| `## Merging`                | Merging deploys through `release.yml`, with automatic rollback (for an app: sends it to testers, with none); the new version | What your merge does                           |

A hotfix for a failed release (an issue `release.yml` opened) has no Sentry issue: its `## Sentry`
section says so and names the release diff it was fixed from.

The PR is a **draft**, labelled `factory:hotfix`, from a `claude/fix-<n>-<slug>` branch. To ship
it, mark it ready and merge it: `release.yml` deploys it, smoke-tests production and rolls back
by itself if the smoke check fails. For a mobile product, merging sends the fix to testers instead, and
nothing is rolled back: a store can't take a build back. The next Build or Verify brings the fix into `develop`. The next
daily run comments on the issue whether the error stopped.

For a browser extension there is no `## Sentry` section. An `## Access` section says that no site or permission was added, and
`## Merging` that merging publishes a zip on GitHub, which everyone installs by hand. The daily run then comments on the issue
that the version is published.

Each hotfix bumps the patch version, because `release.yml` refuses a version that's already
released. If two hotfixes are open, the second one you merge needs its version bumped again.

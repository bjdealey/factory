# ADR 8: Verify a mobile app on GitHub's machines, from the run's log

**Status:** proposed, cycle 3

## Context

A mobile app has no address to test. Cloud sessions have no emulator, can't reach Expo, and can't
download a run's artifacts. They can read logs.

## Decision

A workflow builds `develop` in release mode, runs it on an Android emulator and an iOS simulator, and
prints the results as one line that Verify reads.

## Alternatives

- **Expo's build service for every push.** Its free plan has 15 builds a month for each platform, which one
  Build run could use up. It also needs accounts before the first check.
- **The app's web version in a browser.** It would run anywhere, but native drawing, sound and storage
  are what differ, so it would pass on apps that crash.
- **Screenshots reviewed by an agent.** They are artifacts, which the cloud can't read.

## Consequences

Each check takes tens of minutes. Public repos don't pay for these machines; private ones do. A simulator build isn't signed
as the store's is, so signing is first tried at release.

Each platform builds on one machine and runs its flows on another, which gets only the finished app: a
package's script or the product's config could otherwise change what is reported. The app itself still
says which commit it is and which errors it had, so app code written to lie about them would be believed.
Catching that is left to the review of each PR.

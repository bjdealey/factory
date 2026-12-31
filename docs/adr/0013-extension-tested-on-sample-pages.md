# ADR 13: Verify runs an extension on sample pages

**Status:** proposed, cycle 4

## Context

An extension has no address of its own to test. It works on someone else's site, which changes, may refuse automated
visitors, and shows different content each day.

## Decision

Flows load the built extension in Chromium and open short sample pages, written for the test and served by it at the
site's real address. Verify builds `develop` HEAD in a folder of its own and checks that.

## Alternatives

- **The live site.** Closest to the truth, but a failure could mean the site and not the code, and each run
  would be automated traffic to a site that may not allow it.
- **Saved copies of real pages.** They are the site's own content, and the repos are public.
- **A workflow on GitHub, as for mobile.** An extension needs no phone, and `ci` already runs the flows there.

## Consequences

A flow proves the extension against the structure that the samples have. If the site changes, the flows still
pass. The release PR says so each time, and gives the build to try by hand.

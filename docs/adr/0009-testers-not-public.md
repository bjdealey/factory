# ADR 9: Gate 2 ships a mobile app to testers

**Status:** proposed, cycle 3

## Context

A web release can be undone in minutes. A store release can't, and is reviewed by people.

## Decision

Merging the release PR sends builds to TestFlight and Google Play's internal track, through Expo. The owner
releases to the public in each store. Apple's and Google's keys are stored at Expo, and GitHub holds only
Expo's token.

## Alternatives

- **Submit for public review.** The owner chose against it.
- **Build in GitHub Actions and upload from there.** It needs every signing key in GitHub, and more to maintain.
- **Installable builds with no store.** iPhones still need a paid Apple account, for less.

## Consequences

The factory depends on Expo's service and its queue. "Released" means that the stores took the upload: Apple may still hold or
reject it, and the owner checks that testers see it. iOS needs one session in a terminal to store its keys at Expo. With no
rollback, the way back is a fix that ships as the next version.

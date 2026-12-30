# ADR 10: A mobile product is only mobile, for now

**Status:** proposed, cycle 3

## Context

The web and mobile templates each bring a release workflow, a preview and a rollback story. Together they
would need one version, two deploys, and an answer for when one of them fails.

## Decision

`mobile` can't be combined with `web` or `api` in this cycle. `new-repo.mjs` and `adopt-repo.mjs` refuse it.

## Alternatives

- **One workflow for both.** That is a design of its own, with no product asking for it yet.
- **Let the later template win.** The web app would never deploy, in silence.

## Consequences

An app that needs a server uses a second product, or waits for a later cycle.

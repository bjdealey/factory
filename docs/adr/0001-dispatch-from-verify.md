# ADR 1: Verify starts the Sentry check; nothing runs it on push

**Status:** proposed, decided by merging the spec PR

## Context

The check needs staging to run the commit. Railway deploys a `develop` commit only once its checks
have finished. A check on that commit that waits for the deployment would wait forever, and one that
fails would stop staging from deploying.

## Decision

`staging-sentry.yml` has only a `workflow_dispatch` trigger. `verify-plan.mjs` starts it after it has
seen staging run the commit.

## Consequences

- GitHub only dispatches a workflow whose file is on the default branch, `main`. New products have it
  from their first commit. A product without it gets a warning, never a block: blocking would stop the
  very release that could bring the file to `main`.
- The run belongs to `develop`'s HEAD, after the deployment. `verify-plan.mjs` must not mistake a failed
  one for the reason staging hasn't deployed.

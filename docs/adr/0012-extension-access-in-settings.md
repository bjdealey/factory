# ADR 12: The owner approves an extension's access, in the settings

**Status:** proposed, cycle 4

## Context

An extension can read and change every page that its manifest names. Build's agents write its code, and one
line in a manifest would widen that.

## Decision

The sites and permissions are in `.factory/product.json`, which Build PRs can't change. The build writes the manifest from
it, and `check-package.mjs` compares the built result with it, in `ci` and on the zip that is released.

## Alternatives

- **An ordinary manifest that reviewers watch.** A review can miss a line. A comparison can't.
- **Ask for access while the extension runs.** Chrome can do that, but the approval would then come after the release.

## Consequences

A new site or permission needs a feature's spec PR. The build script and the check are protected too, so changing
how an extension is built is the owner's own PR.

Chrome enforces the policy on the service worker and the settings page. **It enforces none on a content script**, whose requests go to any host.
So all contact goes through the worker, and `check-package.mjs` refuses a network call in the content script. That finds a mistake and not a
disguise. The flows refuse any request they don't know, on the paths they take, and the reviews are the check for the rest.

# ADR 11: An extension is released as a zip on GitHub

**Status:** proposed, cycle 4

## Context

An extension can reach people through the Chrome Web Store, or as a folder that they load themselves. The first
one is for the owner alone.

## Decision

Merging the release PR publishes a zip on the product's GitHub Releases page. The owner unzips it and loads
the folder in Chrome or Edge with developer mode on.

## Alternatives

- **The Chrome Web Store.** It installs and updates by itself. It needs a paid account, keys and a review of each
  version, and couldn't be tested before the first real release. The owner chose against it for now.
- **Hosting our own update address.** Chrome on Windows and macOS takes updates from outside its store only on managed
  computers.

## Consequences

No account and no secret. The published file is the tested file. Updates are by hand, and so is going back to an earlier version. Chrome ties settings to the
extension's ID, which would follow the folder's path, so the manifest carries a public key that fixes it. A store gives
its own ID, so moving to one later starts with empty settings unless the product exports them.

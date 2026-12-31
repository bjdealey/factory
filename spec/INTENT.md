# Intent: factory improves itself, cycle 4

- **Outcome:** `/factory:start "<idea for a browser extension>"` reaches a spec PR, and from there a working
  extension for Chrome and Edge, published as a zip on the product's own GitHub Releases page.
- **User:** the owner, who installs the extension in their own browser.
- **Success:** an extension goes from that command to a published zip through the same two gates as a website,
  with no store account, no server and no secret to set up. The zip that is published is the one that was tested.
- **Constraint:** websites and phone apps keep working as they do. No gate, guard rule or quality bar gets
  weaker. An extension can never reach a site, or use a browser permission, that the owner didn't approve.
- **Out of scope:** the Chrome Web Store and every other store, Firefox and Safari, automatic updates, an extension
  together with a website or server in one product, converting a repo that already holds code, error
  reporting to Sentry, and checking an extension against the live site. The owner's own extension is the first product to
  try this with, not part of it.

## Where this came from

On 31 December 2026 the owner ran `/factory:start` for a browser extension of their own. The factory makes only websites and phone apps, so it couldn't go on. The owner asked for
the factory itself to be changed first, and then used for that extension.

The owner chose that a release goes to GitHub Releases and not to the Chrome Web Store. They were told that
updates are then installed by hand, and that Firefox, Safari, conversion and Sentry would be left out. There
was no separate interview: that exchange stands in for it.

# Intent: factory improves itself, cycle 3

- **Outcome:** `/factory:start "Build this into an expo app"`, run in a repo that already holds an app,
  in a cloud session, reaches a spec PR, and from there an iOS and Android app in testers' hands.
- **User:** the owner, often on a phone, with an existing repo and an idea for a mobile app.
- **Success:** a mobile product goes from that command to TestFlight and Google Play internal testing,
  with the same two gates as a web product. Before them come one PR that adds the factory to the repo,
  and the accounts only the owner can set up.
- **Constraint:** the existing code, its history and its live site keep working. No gate, guard rule or
  quality bar gets weaker. Web products keep working as they do.
- **Out of scope:** public store release, updates without a store build, a web app and a mobile app in one
  product, and desktop. The music player's own app is the first product to try this with, not part of it.

## Where this came from

On 30 December 2026 the owner ran `/factory:start "Build this into an expo app"` in
`pocket-music-player`, in a cloud session. It could not work, for four reasons:

1. The factory ships only web and API products.
2. "This" was an existing repo, and Define can only create an empty one.
3. The setup check at step 0 fails in every cloud session.
4. Verify tests a staging address, which a mobile app doesn't have.

The owner asked for the factory itself to make the fixes, and chose: merging the release PR sends builds
to testers, not to the public stores; and the factory converts the existing repo, not a copy. There was no
separate interview: those answers stand in for it.

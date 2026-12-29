# Intent: factory improves itself, cycle 2

- **Outcome:** the owner can add a feature to a live product from any device, approve it, and leave it
  to finish. This cycle makes the factory work in cloud sessions, sizes the build budget from the
  approved plan, and gives released products a route for new features.
- **User:** the owner of a factory product, often on a phone, where every session is a cloud session.
- **Success:** in a cloud session on a released product, `/factory:start "add X"` reaches a release PR
  with the owner deciding only twice: merging the spec PR and merging the release PR.
- **Constraint:** no gate, guard rule or quality bar gets weaker. Local sessions and existing products
  keep working as they do.
- **Out of scope:** setup helpers and checked tokens, the design step, and Verify's late or repeated
  findings. They are later cycles.

## Where this came from

On 29 December 2026 the owner asked to fix shortcomings seen in their factory sessions, using the
factory itself, and chose these three from six. The evidence is
[the pilot report](../docs/pilot/report.md), the owner's cloud sessions, and the cloud session this
spec was written in, where each limit below was measured. There was no separate interview: the owner's
answers in that conversation stand in for it.

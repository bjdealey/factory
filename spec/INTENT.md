# Intent: factory improves itself, cycle 1

- **Outcome:** the factory runs from Gate 1 to Gate 2 without needing its owner because of its own
  faults. This cycle fixes the five faults that caused the most interruptions in the first pilot.
- **User:** the owner of a factory product, who wants two decisions and unattended progress between
  them.
- **Success:** each fault, replayed as a test, no longer stops the pipeline or calls the owner.
- **Constraint:** no gate, guard rule or quality bar gets weaker, and existing products keep
  working. One exception, for the owner to accept: the quality gate stops repeating itself about
  tests it has already given up on ([ADR 2](../docs/adr/0002-quality-gate-memory.md)).
- **Out of scope:** the design step, a feature route after release, budgets, cloud support and
  setup helpers. They are later cycles.

## Where this came from

On 29 December 2026 the owner asked for the plugin to be assessed from session history, then for the
factory to be used to improve itself. There was no interview: the assessment and the owner's reply
stand in for it. The evidence is in [the pilot report](../docs/pilot/report.md) and in the sessions
behind it.

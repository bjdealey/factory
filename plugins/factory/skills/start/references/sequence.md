# Where Define got to

For `/factory:start --continue`, in a session started in the product repo (the guard must be
on). Run the checks there on the `factory/spec` branch, top to bottom; carry on from the first step whose output is missing. Each later step is
safe to run again.

| Step | Done when |
| --- | --- |
| 1 Interview | `spec/INTENT.md` is on `factory/spec`, or `./<name>.intent.md` exists next to the repo folder |
| 3 Repo | `.factory/ledger.json` exists and `spec/INTENT.md` is on `factory/spec` |
| 3 Setup | `setup-check.mjs --product <owner>/<name> --platforms web` reports every required step ✅ or ⏳ (protection included). In a cloud session it can't run: step 3 says what to do instead, and this row counts as done |
| 4 Spec | `spec/SPEC.md` is committed |
| 5 Constraints | `git diff --name-only main...factory/spec` lists `CONSTRAINTS.md` |
| 6 Interfaces | `spec/interfaces.md` is committed |
| 7 ADRs | `docs/adr/` holds at least one ADR |
| 8 Doubt review | `.factory/doubt.json` exists |
| 9 Plan | `.factory/plan.json` passes `create-issues.mjs --check` |
| 10 Budget and issues | `tasks/plan.md` names issue numbers (`#12`), not keys |
| 11 Spec PR | `ledger.mjs get --field gates.gate1` isn't `null`, or `node "<plugin>/bin/gh.mjs" pr list --head factory/spec --state open --json number` finds one |
| 12 Gate 1 | the ledger's stage is `gate1`: start the wait |

The interview can't be resumed half-way: if there's no intent file, ask from the beginning,
using anything already said in this conversation as your guesses.

# Where Define got to

For `/factory:start --continue`, in a session started in the product repo (the guard must be
on). Fetch, switch to `<branch>` and bring it up to date with `origin`: another session may have got
further. Then go down the table, and carry on from the first step that isn't done. Each later step is safe to
run again.

A file counts only if **this branch changed it**, because `main` can hold one from before:

```bash
git fetch origin main <branch>
git diff --name-only origin/main...HEAD
```

"Listed" below means listed there. **For the first cycle of a repo that the factory was added to**, "After the merge" in
[convert.md](convert.md) comes first. There the interview was held before the merge, so step 1 is done when `spec/INTENT.md` is on
`origin/main`: never hold it again.

| Step | Done when |
| --- | --- |
| 1 Interview | `spec/INTENT.md` is listed (on `origin/main`, for a repo that the factory was added to), or `./<name>.intent.md` exists next to the repo folder |
| 3 Repo | step 1 is done and `.factory/ledger.json` exists. In a new clone it doesn't: `ledger.mjs rebuild --new` makes it |
| 3 Setup | `setup-check.mjs --product <owner>/<name> --platforms web` (for a mobile product or an extension, as step 3 says) reports every required step ✅ or ⏳ (protection included), but for the Expo, store and Sentry steps of a mobile product, which can stay open. In a cloud session it can't check anything: step 3 says what to do instead, and this row counts as done |
| 4 Spec | `spec/SPEC.md` is listed |
| 5 Constraints | `CONSTRAINTS.md` is listed |
| 6 Interfaces | `spec/interfaces.md` is listed |
| 7 ADRs | a file in `docs/adr/` is listed |
| 8 Doubt review | `spec/cycles/<slug>/doubt.json` is listed |
| 9 Plan | `spec/cycles/<slug>/plan.json` is listed, and passes `create-issues.mjs --check` |
| 10 Budget, issues, approval | `spec/cycles/<slug>/approval.json` is listed, and `tasks/plan.md` names issue numbers (`#12`), not keys |
| 11 Spec PR | `ledger.mjs get --field gates.gate1` isn't `null`, or `node "<plugin>/scripts/gh.mjs" pr list --head <branch> --state open --json number` finds one |
| 12 Gate 1 | the ledger's stage is `gate1`: start the wait |

The interview can't be resumed half-way: if there's no intent file, ask from the beginning,
using anything already said in this conversation as your guesses.

# Evals

`claude plugin eval` cases for the factory's own skills: one `status-<state>` and one
`resume-<state>` case for each ledger fixture in `tests/fixtures/ledgers/`, and `setup-missing`,
which runs `/factory:setup` on a machine with steps left to do (no Railway CLI, nothing confirmed)
and checks it reports them with a fix and changes nothing, `planner-risk`, which has the
planner agent label ten issues with the risk rubric and checks each label, and `reviewer-blocks`,
which has the Build reviewer weigh a diff that skips a test, removes an assertion and adds a
`@ts-ignore`, and checks it blocks all three, and `verify-unguarded`, which runs `/factory:verify` outside a product checkout and checks it stops at the guard: no workflow, no block, no question. Each scaffolded case's
`scaffold.sh` copies its `ledger.json` (a copy of that fixture, checked by
`tests/foundation/evals.test.mjs`) into the eval workspace.

Run them from the repo root (Haiku is enough; there are no LLM graders):

```bash
claude plugin eval plugins/factory --model haiku --runs 1 --scaffold --trust-plugin \
  --ablation none --no-publish --allow-tools "Bash(node:*)"
```

Cases that grant a shell tool need a sandbox to confine it, so they run on Linux or macOS (and in
CI); on Windows `claude plugin eval` refuses them before the model starts.

The workspace isn't a git checkout, so `gh` fails there: these cases also check that status and
resume carry on from the local ledger when GitHub can't be read.

In CI, `.github/workflows/plugin-evals.yml` runs the same command on `ubuntu-latest` whenever a
skill, `bin/`, `hooks/` or an eval changes. It needs the `CLAUDE_CODE_OAUTH_TOKEN` repository
secret and skips without it.

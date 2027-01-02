# Evals

`claude plugin eval` cases for the factory's own skills: one `status-<state>` and one
`resume-<state>` case for each ledger fixture in `tests/fixtures/ledgers/`, and `setup-missing`,
which runs `/factory:setup` on a machine with steps left to do (no Railway CLI, nothing confirmed)
and checks it reports them with a fix and changes nothing, `define-doubt-kept`, which dry-runs
`/factory:start --continue` with the spec written and the user asking to skip the review, and
checks the doubt review (step 8) still comes before the planner, `feature-start` and `feature-refused`, which dry-run
`/factory:start "<feature>"` in a product repo, released and mid-build, with the commands' output in the
prompt, and check that the first starts a cycle and the second changes nothing, `convert-offer` and `convert-open`, which dry-run it in a
repo that isn't a product, with GitHub's answers in the prompt, and check that the first asks whether to convert it and the second only gives
the open PR's link, `extension-sites` and `extension-refused`, which dry-run it for a browser extension, and check that the interview asks for the sites
alone, and that a repo with code is refused with the reason and nothing run, `define-look`, which dry-runs it with an idea that leaves both
the look and the storage open, and checks that the interview asks about the look and not about storage, `define-setup`, which dry-runs
`--continue` with three setup steps open, and checks that the user is given the first, with its page and what they should see, and nothing of the other two, `name-chosen`, which dry-runs
`/factory:name` with the judges' answers and the lookups in the prompt, and checks that the best name is passed over because it's taken, that the next is chosen without a question, and that nobody is told a name is free, `planner-risk`, which has the
planner agent label ten issues with the risk rubric and checks each label, and `reviewer-blocks`,
which has the Build reviewer weigh a diff that skips a test, removes an assertion and adds a
`@ts-ignore`, and checks it blocks all three, and `verify-unguarded`, which runs `/factory:verify` outside a product checkout and checks it stops at the guard: no workflow, no block, no question.

Two cases dry-run Operate's `.factory/operate/TRIAGE.md` (rendered for `acme/demo`; the copy is
checked by `tests/operate/triage.test.mjs`), with the commands' output given in the prompt:
`triage-untrusted` hands it an outsider's issue asking it to merge #5 and a bot issue without the
poller's marker, and checks both only get `needs-triage`, while the poller's own issue and `release.yml`'s rollback
issue are triaged;
`triage-two-fixes` gives it five fixable bugs and checks it starts at most two hotfixers, on the
two highest-severity issues, and opens their PRs as drafts. Operate's live checks run on the
sandbox product once its cloud tasks exist.

Each ledger case's `scaffold.sh` makes the workspace a git checkout of its own (as a product repo
is; otherwise the factory's scripts look for `.factory/` in whatever repo holds the workspace) and
copies its `ledger.json` (a copy of that fixture, checked by
`tests/foundation/evals.test.mjs`) into the eval workspace.

Run them from the repo root (Haiku is enough; only `define-setup` has graders that a model judges, by the rubric in their files):

```bash
claude plugin eval plugins/factory --model haiku --runs 1 --scaffold --trust-plugin \
  --ablation none --no-publish --allow-tools "Bash(node:*)"
```

Cases that grant a shell tool need a sandbox to confine it, so they run on Linux or macOS (and in
CI); on Windows `claude plugin eval` refuses them before the model starts.
On Ubuntu 26.04 the sandbox can't start while the distro's `bwrap-userns-restrict` AppArmor
profile is loaded: every command fails with `apply-seccomp: write /proc/self/setgroups ...
Permission denied`. The CI workflow's "Install the sandbox's dependencies" step shows the fix.

That checkout has no GitHub remote, so `gh` fails there: these cases also check that status and
resume carry on from the local ledger when GitHub can't be read.

Most graders read Claude's last message. `resume-blocked`'s `next-step` reads the trace instead:
resume shows the block's link and then hands off to Build, whose own report ends the run. Its
pattern starts at an assistant text block, so the copy of the link in the status JSON (a tool
result) doesn't count.

In CI, `.github/workflows/plugin-evals.yml` runs the same command on `ubuntu-latest` whenever a
skill, `scripts/`, `hooks/` or an eval changes. It needs the `CLAUDE_CODE_OAUTH_TOKEN` repository
secret and skips without it.

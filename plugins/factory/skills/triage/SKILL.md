---
name: triage
description: Runs the factory's Operate triage once, by hand, in a live product repo - the same .factory/operate/TRIAGE.md the daily and issue cloud tasks follow - labelling new sentry and bug issues, opening at most two draft hotfix PRs into main, and logging the run on the operate-log issue. Use to run triage now, or to try Operate before its cloud tasks exist.
allowed-tools: Read, Write, Glob, Grep, Agent, Bash(gh api:*), Bash(node:*), Bash(git status:*), Bash(git fetch:*), Bash(curl:*), Bash(date:*), Bash(mkdir -p .factory/tmp/operate), Bash(rm -rf .factory/tmp/operate)
---

# Triage: one Operate run, by hand

Operate normally runs as two cloud tasks (see [budget.md](references/budget.md) for what they
cost). This skill runs the same procedure in your session, as a **manual** run. It changes
nothing a cloud run wouldn't: labels, comments, at most two **draft** PRs into `main`, and one
entry on the operate log. Nothing merges or deploys.

Arguments: `$ARGUMENTS`. `--no-fix` runs triage only. `#<issue>` triages just that issue.

## Steps

1. **In a product repo, with the guard on.** The guard loads only in a session started inside the
   product repo. Check that your working directory, as your environment shows it, is a product
   repo: it has `.factory/hooks/guard.mjs`. If not, tell the user to open a Claude Code session in
   the product folder and run `/factory:triage` there, and stop.
2. **Operate is in the repo.** If `.factory/operate/TRIAGE.md` or
   `.claude/agents/triager.md` is missing, the product predates Operate: tell the user to run
   `/factory:setup`, which lists the step that adds Operate's files, and stop.
3. **Fixes only from a clean checkout.** If `git status --porcelain` lists anything, the run
   can't branch for a fix without carrying that work along: run triage only, and say why.
4. **Sentry.** A manual run reads Sentry only when `SENTRY_READ_TOKEN` is in your environment.
   `SENTRY_ORG` and `SENTRY_URL` come from your environment or, when unset, from the repo
   variables (`gh api repos/<repo>/actions/variables/SENTRY_ORG --jq .value`): pass them to the
   agents in their prompts. Without a token, triage works from the issues alone. A browser extension (`apps/extension/`) has no
   Sentry: skip this step.
5. **Run it.** Read `.factory/operate/TRIAGE.md` and follow it exactly, as a **manual** run, with
   these changes from the arguments and step 3:
   - triage only: treat `mode` as `triage-only`, whatever the log says;
   - `#<issue>`: collect just that issue, as an issue run would, but log it as `manual`.
6. **Report** in two or three lines: what was triaged, the draft PRs (with links), the issues
   that need the user, and the log entry's link. The PR body format is in
   [pr-body.md](references/pr-body.md).

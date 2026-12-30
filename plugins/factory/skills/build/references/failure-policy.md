# When an issue can't be finished

Build never asks. When an issue runs out of attempts, it's **blocked**: the rest of the build
carries on, and the user gets one action per blocked issue.

## What blocking does

`scripts/block-issue.mjs` (run by the workflow, or by `/factory:build` if the workflow couldn't):

1. Labels the issue `factory:blocked` (removing `factory:ready` and `factory:in-progress`).
2. Comments on it with the phase, the reason and the action that unblocks it.
3. Turns its PR, if it has one, into a **draft** with a comment, so the work isn't lost. You can
   fix it by hand, or run `/autofix-pr` on it.
4. Records `blocked` in the ledger.

Issues that depend on it are **skipped** (`blocked: dependency #n`) and stay `factory:ready`, so
the next build picks them up.

## The action that unblocks it

| Phase | Why it stopped | Action |
| --- | --- | --- |
| `implement` | Two attempts couldn't make the issue's Verify command pass | Make the acceptance criteria or Verify command achievable, then label it `factory:ready` again |
| `review` | Blocking findings were left after 2 fix attempts or 3 review rounds: the reason lists up to 10 with file and line, then how many more there are. Or a reviewer crashed in the last round, so no one cleared the PR | Settle the findings on the draft PR (fix the branch, or narrow the acceptance criteria), then label the issue `factory:ready` again |
| `ci` | Three attempts couldn't get the checks green, or couldn't merge for another reason (GitHub didn't answer, a push was refused) | Fix the failing check (or run `/autofix-pr` on the draft PR), or settle the other reason, then label the issue `factory:ready` again |

Labelling it `factory:ready` again means removing `factory:blocked` too. Then `/factory:resume`
(or `/factory:build`) unblocks the stage and builds what's left. An issue with an open PR carries
on from review, and Build marks that PR ready for review again first, since GitHub won't merge a
draft.

## Other stops

- **Budget:** when the next issue doesn't fit in `maxAgentCalls`, nothing new starts; the run
  ends `interrupted` and the next `/factory:build` carries on. Nothing is blocked.
- **Usage limits:** an agent that hits one fails; its issue stays `ready` or `in-progress` for
  the next run.
- **A dependency cycle:** nothing starts. Edit the issues' Depends on sections.
- **A precondition:** `build-plan.mjs` names the check and its fix (see the skill's step 1).

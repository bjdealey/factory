# Interfaces

## `scripts/lib/gh.mjs` in the cloud

`ghJson`, `ghRun`, `ghSucceeds` and `ghStatus` keep their signatures. When `CLAUDE_CODE_REMOTE` is
`true`, they pass the arguments to `scripts/lib/gh-rest.mjs`, which runs `gh api` calls and returns what
`gh` would have printed. `FACTORY_GH_REST` (`1` or `0`) overrides the choice, for tests. A test's stand-in for `gh`
(`FACTORY_GH_BIN`) otherwise answers for itself.

- `gh api`, `gh run list`, `gh run view` and `gh pr diff` go through as they are.
- `state` is upper case, dates are ISO, `labels` are objects with `name`, as `gh` prints them.
- An issue's `closedByPullRequestsReferences` comes from merged and open PRs whose body closes it,
  into any branch. (`gh` itself links only PRs into the default branch.)
- Issue lists leave out pull requests, which REST includes.
- `pr checks` counts a cancelled check as failed (exit 1), which `gh` doesn't, because a merge may follow.
- `pr ready` and `pr ready --undo` use the session's `ccr` route for PRs.
- An unsupported command or field throws `UnsupportedGhError`, a `GitHubUnavailableError`, naming it.
- A 403 from the session's proxy throws `NotReadableHereError`, also a `GitHubUnavailableError`. R3's
  checks catch only that one.
- `lib/checklist.mjs`, `protect-repo.mjs` and any other script that starts `gh` itself goes through this
  file. The guard doesn't: its copy in products is unchanged.

## `scripts/gh.mjs`

`node gh.mjs [--repo o/n] <command>`: the same arguments and output as `gh`, for

- `pr view | list | diff | checks | create | edit | comment | ready`
- `issue view | list | create | edit | close | comment`
- `run view | list | watch`

`pr edit` takes title, body and labels only, on an open PR. `pr create` takes base `develop`, or `main`
from `factory/spec*`. Anything else exits 2 and says the command isn't allowed. A GitHub failure exits 4.
`issue edit` and `issue close` refuse a PR's number. In a cloud session, `pr view` leaves out gh's
`projects:` and `auto-merge:` lines.

## `scripts/merge-pr.mjs`

`node merge-pr.mjs <pr> --repo <o/n> --subject <text>`

| Exit | Meaning |
| --- | --- |
| 0 | merged into `develop`, now or before: `{ok, pr, sha, branchDeleted}` |
| 1 | refused: `{ok: false, reason}`. Base isn't `develop`, a fork, a draft, closed, conflicts, the constraint check, or a check that failed, hasn't finished, or a missing `ci` |
| 4 | GitHub couldn't be read, or refused the merge; nothing is assumed merged |

It reads the PR, runs the constraint check, and reads every check run and commit status on that head, one by one: GitHub's combined state says `pending` when there are no statuses.
Skipped and neutral runs pass. Then it squash-merges naming that head's commit, so a later push isn't
merged, reads the PR again, and reports 0 only if it says merged. While GitHub hasn't worked out whether
the PR can merge, it asks again for up to a minute. `merge-bump.mjs` uses the same function, with its own
file check in place of the constraint check.

## Staging address

`node preview-web.mjs --print-url [--repo o/n]` prints it, following R3.4, for agents to put in
`STAGING_URL`. A deployment on GitHub counts only if it succeeded, its environment is `staging`, and its address is
an `https` one ending in `.up.railway.app`. Railway's own records link to its dashboard, so they
don't count.

## Cycle files

On the spec branch, committed, in `spec/cycles/<slug>/`:

| File | Holds |
| --- | --- |
| `approval.json` | `{ "cycle": "<slug>", "issues": [101, 102], "buildBudget": 360 }` |
| `doubt.json` | the doubt review's findings and what was done with each |
| `plan.json` | the plan |

`v1` is the slug of a product's first cycle, and new products get these files too. `approval.json` is
read from the spec PR's merge commit. A malformed file is an error, never a default. The release
workflow already ignores `spec/`, so merging them deploys nothing.

A spec PR without the file is from before 0.11.0. If the product has had no release, Gate 1 readies every
planned issue, as today. If it has, Gate 1 stops and says to run `/factory:start --continue`, which
writes it in a new spec PR.

## Task issue marker

`<!-- factory:task v1 key=<key> cycle=<slug> -->`. An issue without `cycle` belongs to `v1`.
`create-issues.mjs --cycle <slug>` reuses an open planned issue only if both match. The cycle decides
nothing else.

## Ledger

`ledger new-cycle` works only at `released` or `operate`: it sets the stage to `gate1`, clears both
gates, and keeps issues, runs and the release. No field is added.

`rebuild` follows R4.2. The newest spec PR that isn't closed is the current one. While it's a draft,
both gates are empty. A release PR opened before the current spec PR merged is dropped. "Issues still
planned" means the ones in `approval.json`; for a spec PR without it, that every task issue is still
planned, or done if the product had a release before that PR merged and no issue has been closed
since. A spec PR that should have the file and
doesn't is at `gate1`, whatever its issues. For `released`, a release must have been published after the release PR merged.

`resume` and `status` read `gate1` or `gate2` with the gate `passed` as "Claude's turn".

## Build runs on the spec PR

One comment per run, which `run-start` creates and `run-end` edits, with `<!-- factory:reply -->` so
nothing wakes for it:

    <!-- factory:build-run {"id":"build-2","issues":[101,102],"limit":160,"used":null} -->

`rebuild` restores Build's runs from these comments, and `run-start` takes the next id after both the
ledger's and the comments'. `run-end` edits the comment by its GitHub id. Two comments with one run id
are an error. `used` is `null` until the run ends. Only comments by people with write access count. If the comment
can't be written, Build doesn't start.

## `build-plan.mjs`

Its JSON gains

    budget: { approved: 360 | null, used: 200, usedIsExact: true, expected: 96, limit: 160, enough: true }

`used` is `null`, with an `error`, when what was approved or used can't be read. `unended`, `{ id, startedAt }`,
is the newest run when it recorded no end.

`expected` is the estimate for the issues left, times 1.5. The check `budget` fails when `limit` is below
the least that `workflows/build.js` needs for the cheapest issue it could start now, unless `--max-agent-calls` was
given. Both use one shared function for that least.

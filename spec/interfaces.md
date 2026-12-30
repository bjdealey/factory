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

## Product settings

`.factory/product.json`, committed from 0.12.0: `_gitignore` gains `!.factory/product.json` and `!.factory/protection/`.
`new-repo.mjs` and `adopt-repo.mjs` write it. Without the file, readers do what they do today. Cycle 3 adds:

    "mobile": { "id": "com.example.player", "stores": ["ios", "android"], "expoProject": "", "ascApp": "" },
    "existing": ["index.html", "ipod.js", "docs/notes.md"]

`mobile` is there only with that platform. `id` is two or more dot-separated words of lower-case letters and digits, each
starting with a letter and none a Java keyword: both stores take that. `expoProject` is Expo's project id and `ascApp` is App Store Connect's app id (iOS only). Neither
is secret, and both start empty. The owner gives them in setup, and Define writes them on the spec branch, so the owner approves
them by merging. Later changes come as a PR that the owner merges, since `merge-pr.mjs` refuses the file.

`existing` is there only for an adopted repo: paths from the root, a folder (with `/`) only when the factory adds nothing inside it.
`eslint.config.mjs` reads it, and the same paths are in `.prettierignore` and `release.yml`. From 0.12.1, when the list isn't empty, whatever is outside the
factory's own folders and root files (`FACTORY_FOLDERS` and `FACTORY_FILES` in `lib/product.mjs`) is the owner's too, so what they add later is left alone:
`release.yml` then has `paths`, with what does start a release, instead of `paths-ignore`.
An existing README and licence aren't in the list, since they aren't code, but Prettier and `release.yml` skip them too.

`ledger rebuild` reads `platforms` from this file first, then from `apps/`.

## `scripts/adopt-repo.mjs`

`node adopt-repo.mjs --platforms <list> --title <text> --description <text> --intent <file> [--app-id <id>]
[--stores ios,android] [--check]`, in the repo. The product's name is the repo's name, in lower case, with
other characters made hyphens.

| Exit | Meaning |
| --- | --- |
| 0 | `{ok, branch, pr, added, merged, existing, live}`. With `--check`, the same without `branch` and `pr`, and nothing changed |
| 1 | refused: `{ok: false, problems: [{problem, fix}]}`, and nothing changed |
| 2 | bad usage |
| 4 | GitHub couldn't be read, or refused the push or the PR. The branch stays, and running it again goes on from there: its commit has the trailer `Factory-Adopt: v1`, which is how the script knows its own |

It works in a temporary worktree, so the checkout never changes. The intent file is `.factory/adopt.intent.md`, which git is told to
ignore through `.git/info/exclude`. `merged` names each merged file and what was added to it:

- `package.json`: the factory's fields and scripts win, a displaced script becomes `original:<name>`, and dependencies are joined. A dependency
  that both name with different versions is a problem.
- `.gitignore`, `.prettierignore`: the factory's lines come after the existing ones. In `.prettierignore`, those that name the factory's own places come first,
  so that they bring back nothing that another line skips.
- `.gitattributes`: the factory's line comes **before** the existing ones, because there the last match wins.

`live` lists what may serve the repo: GitHub Pages, and each existing workflow. With Pages on, and no `.nojekyll` or `_config.yml`, it adds a
`_config.yml` that excludes the factory's files and Jekyll's own defaults. If there is a `_config.yml`, the PR says what to add to it.

`node adopt-repo.mjs --finish`, after the merge, fetches the adoption PR's merge commit and its first parent (a shallow clone lacks them), and checks that every
file of the parent is the same in the merge except the merged four. Then it pushes `develop` at `main`, and creates the labels
and the ledger. It warns if the "pages build and deployment" run for that commit failed. Safe to run again. It exits as above, and prints
`{ok, sha, develop, labels, ledger, warnings}`: `develop` and `ledger` are `made` or `there`, and `labels` names the ones it made. A file that the merge
changed is refused until `main` has it back as it was.

### Where an adoption is

| GitHub shows | `/factory:start "<idea>"` | `--continue` and `/factory:resume` | `/factory:status` |
| --- | --- | --- | --- |
| no `factory/adopt` PR, no settings on `main` | asks to convert, then interviews | say that nothing has started, and give the command | the same |
| the adoption PR open | gives its link; asks nothing | the same | waiting for the owner's merge |
| it merged, no `develop` | does what `--continue` does | `--finish`, then step 4 | Claude's turn |
| `develop` exists, no spec PR | the same | the first step whose file isn't there | Define |
| the PR closed without merging, or merged with no settings on `main` | says so, and asks whether to start again | say so, and give the command | the same |

The first cycle of an adopted repo counts the interview as done when `spec/INTENT.md` is on `main`. "Adopted" means that the settings on
`main` have `existing`, which is `[]` for a repo with only a README. In that cycle, `guard.mjs` being there doesn't make a request a feature.
`ledger rebuild` takes the merged states as stage `define` without `--new`, in a checkout that has the merge: in one from before it, it says to
pull and to start a new session, since the guard isn't on there. A copy or fork of an adopted repo, with no adoption PR of its own, isn't one.

`gh.mjs pr create` also takes base `main` from `factory/adopt`. `label create --force` gets a cloud form: create, and on "already exists", update.

## `scripts/preview-mobile.mjs`

`node preview-mobile.mjs --sha <sha> [--repo o/n] [--timeout <seconds>]`, default 90 minutes. It prints

    { "kind": "run", "url": "<the run>", "sha": "…", "ready": true, "detail": "…",
      "flows": [{ "platform": "android", "name": "home", "ok": true, "screens": ["home"], "errors": 0 }] }

| Exit | Meaning |
| --- | --- |
| 0 | ready: the newest run for that commit passed, on every store in the settings, with at least one flow each |
| 1 | not ready: failed, cancelled, unfinished in time, or for another commit |
| 4 | GitHub couldn't be read |

`apps/mobile/src/factory/report.ts` logs `factory:app {"sha":"…"}` when the app starts, and `factory:error {"type":"…"}` for each uncaught
error, with its type and never its message. It is on the constraint check's protected list, with `apps/mobile/scripts/preview-report.mjs`, which
turns the device's log and Maestro's results into one line of the job's log:

    factory:preview {"platform":"android","sha":"<what the app reported>","flows":[…]}

A job with no such line, with two, or with a line that isn't valid, isn't ready. A flow is `apps/mobile/.maestro/<name>.yaml`, and its first
line, `# screens: home, settings`, names the spec's key screens it opens. The constraint check counts a flow file as a test, and
its `assert…` steps as assertions.

## Ship contract: mobile

`ship/mobile/contract.json` has the same four steps as web's: `preview` runs `preview-mobile.mjs`;
`release` is the job `release-mobile`; `smoke` has the runner `preview`, since a store build can't
be opened from CI; `rollback` is `{ "automatic": null, "manual": null, "who": "you" }`. The skill is `factory:ship-mobile`. The schema changes to allow it:
`waitMinutes` up to 100, `kind` `run`, the runner `preview`, a null `automatic` and `manual`. Web's contract doesn't change.

`release.yml` for mobile reads `EXPO_TOKEN` from the `production` environment. Everything else secret is stored at Expo and never reaches GitHub: Apple's
and Google's keys, and Sentry's upload token as a variable of Expo's `production` environment. It writes the submit settings itself, with Google's
track fixed to `internal`. It reads the environment's branch policy with its own token. Its issue has the same
`factory:release-rollback` marker, so `release-watch.mjs` and Operate read it as they do today.

## Verify for a mobile product

`verify-plan.mjs` gives the workflow `platform: "mobile"` and `preview: {url, flows}`, and leaves `stagingUrl` out. It awaits `ci` and the preview together,
at most 110 minutes in all, and the skill gives the command the longest time limit, 120. For web, `args` and waits
don't change. The release PR's evidence line is ``- Preview: <run> (sha <7>)`` in place of `- Staging:`, and
`verify-plan.mjs` reads either.

## Protection from GitHub's website

`.factory/protection/factory-main.json` and `factory-develop.json`, in the form that GitHub's
"Import a ruleset" takes. They hold only the rulesets; the environment and secret scanning are separate steps. They are made from `RULESETS` in `lib/protection.mjs`, and a test checks they match.

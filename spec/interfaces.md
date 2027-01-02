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
factory's own folders and root files (`factoryPlaces` in `lib/product.mjs`) is the owner's too, and in `.github/` and `.claude/` whatever the factory didn't add, so what they add later is left alone:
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
- `.gitignore`, `.prettierignore`: the factory's lines come after the existing ones.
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

# Cycle 4: extensions

## Settings for an extension

`.factory/product.json` gains, only with the platform `extension`:

    "extension": { "key": "<base64>", "sites": ["https://www.example.com/*"], "permissions": ["storage"] }

- `key` is the public half of an RSA key that `new-repo.mjs` (or `adopt-repo.mjs`) makes and whose private half it never
  writes anywhere. It isn't secret. Readers refuse one that isn't a 2048-bit RSA public key.
- `sites` has at least one Chrome match pattern: `https://`, a host with at least two labels, which may start with `*.`, no port, and a
  path. After a `*.` there must be at least two labels. A short list in `lib/product.mjs` of shared endings (`co.uk`, `com.au`, `github.io`, `web.app` and
  the like) doesn't count as a host. It isn't the whole public suffix list, so the interview explains every `*.`.
- `permissions` always has `storage`, which the scripts add. `alarms` and `notifications` are the only others accepted. The rest are refused by name:
  `activeTab` and `contextMenus` see pages outside the sites, and `tabs`, `cookies`, `webRequest` and `scripting` reach further than this cycle's checks do.

`extensionSettings(sites, permissions, key)` in `lib/product.mjs` checks them and throws `ProductError`, as `mobileSettings` does.
`platformProblem` answers `extension with <others>: an extension is a product of its own, so make two`.

`new-repo.mjs` takes `--sites <pattern,…>` (required) and `--permissions <name,…>` (besides `storage`), only with `extension`.
`adopt-repo.mjs` takes the same, keeps the key of a `factory/adopt` that it made before, and exits 1 with a problem when the repo has any file other than a README, a licence, `.gitignore` and
`.gitattributes`.

## `scripts/extension-access.mjs`

`node extension-access.mjs`, in the product repo, prints the lines that start an extension's spec PR: every site and permission in the checkout's
settings, with those added since the newest release tag marked as new. Before the first release, all are new. A site made wider counts as new. Exit 0
printed them, 1 the settings of either can't be read, aren't committed, or differ in the key, or the tag isn't on `main`, or the checkout isn't at the head of its own branch on GitHub, or is on `main` or `develop`, and then it prints no list, 2 bad usage. The release PR uses the same comparison.

## The extension's files

| Path | What |
| --- | --- |
| `apps/extension/src/content.ts` | runs on the sites; one classic script when built |
| `apps/extension/src/worker.ts` | the service worker, a module |
| `apps/extension/src/factory/recorder.ts` | runs first in the worker; keeps uncaught errors, rejections and policy violations in `globalThis.__factoryErrors`; protected |
| `apps/extension/src/settings.html`, `settings.ts` | the settings page |
| `apps/extension/manifest.base.json` | name, description, icons and which file does what. No sites, permissions, version, key or policy: the build refuses one that has them |
| `apps/extension/scripts/build.mjs` | writes `dist/`; protected |
| `apps/extension/scripts/check-package.mjs` | protected |
| `apps/extension/scripts/e2e.mjs` | protected; runs the flows, or those named, which it looks for in the names of the files in `e2e/`, as Playwright itself doesn't. A name that no flow has fails, and so does any option but the few that can't make it pass without running a flow. The checks run it by its path |
| `apps/extension/scripts/zip.mjs` | protected; the same input gives the same bytes |
| `apps/extension/playwright.config.ts` | which flows run, and how; protected |
| `apps/extension/e2e/factory/extension.ts` | the Playwright fixture that loads the extension; protected |
| `apps/extension/e2e/pages/<name>.html`, `apps/extension/e2e/*.spec.ts` | sample pages and flows |

The render leaves out the common `e2e/`, `playwright.config.ts` and `db-migrate.mjs`. `pnpm e2e` runs the flows.

`dist/manifest.json` gets `host_permissions` and each content script's `matches` from `sites`; `permissions`; `version` from the root
`package.json`; `key`; and

    content_security_policy.extension_pages:
      default-src 'self'; script-src 'self'; object-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'none'; connect-src 'self' <origins>

`<origins>` is each site without its path, and for `https://*.example.com` also `https://example.com`, which Chrome's pattern covers and the policy's doesn't. `dist/build-info.json` is `{ "sha", "version" }`, from `FACTORY_SHA` or `git rev-parse HEAD`.
At version 0.0.0, before the first release, the manifest says `0.0.0.1`, since Chrome refuses all zeros, and `check-package.mjs` expects that.

## `check-package.mjs`

`node apps/extension/scripts/check-package.mjs <folder> [--sha <sha>]` prints `{ok, problems: [{rule, detail}]}`. Exit 0 is fine, 1 has problems,
2 is bad usage. Rules: `manifest`, `sites`, `permissions`, `key`, `version`, `policy`, `missing-file`, `remote-code`, `page-network`, `source-map`, `sha`.

- `manifest` accepts these fields and refuses every other: `manifest_version`, `name`, `description`, `version`, `key`, `icons`, `minimum_chrome_version`,
  `permissions`, `host_permissions`, `content_security_policy.extension_pages`, `background` (`service_worker`, `type`), `options_ui` (`page`, `open_in_tab`),
  `action` (`default_title`, `default_icon`, `default_popup`), and `content_scripts` (`matches`, `js`, `css`, `run_at`). So a toolbar button with a popup is
  allowed, and `optional_host_permissions`, `externally_connectable`, `web_accessible_resources`, `update_url`, `world` and `all_frames` aren't. Define compares the
  spec with this list. A field beyond it needs the owner's own PR.
- `remote-code` is a `<script src>` or an `import` from an `http(s)` or protocol-relative address, `importScripts` of one, `eval(` or
  `new Function(`, in any built file.
- `page-network` is `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket`, `EventSource`, `WebTransport` or a dynamic `import(` in a built content script.

## The flow fixture

`apps/extension/e2e/factory/extension.ts` exports `test` and `expect`. `test` has `extension: {id, context, open(path), restart()}` and
`sample(address, page, options?)`, which answers one address from `pages/`. It loads `EXTENSION_DIR`, or `apps/extension/dist`. After each
flow it fails with the list of refused requests, page errors, and what the recorder holds in the worker and in each of the extension's pages. If the worker
restarted, the fixture reads each one it saw. There is no way to allow an error: a flow for a failure answers with one, and the extension handles it.

The constraint check refuses, in a Build PR, a change to a protected file above, and a file in `apps/extension/e2e/` that imports from `@playwright/test` or
`playwright`, or calls `route.continue`, `route.fetch`, `unroute` or `unrouteAll`.

## `scripts/preview-extension.mjs`

`node preview-extension.mjs --sha <sha> [--keep]`, in the product repo, prints

    { "kind": "folder", "url": "", "path": ".factory/preview/<sha>", "dist": "…/apps/extension/dist", "sha": "…", "ready": true, "detail": "…" }

| Exit | Meaning |
| --- | --- |
| 0 | ready: built from that commit, the package check passed with `--sha`, and Chromium started its service worker |
| 1 | not ready, with why |
| 2 | bad usage, or not a commit of this repo |

It makes a detached git worktree at that path, or uses one whose commit and lockfile match and which has no changes, and removes those of other
commits. It installs with `--frozen-lockfile`, and in a cloud session takes its browser from `browsers.mjs --channel chromium`. That option is new: it starts Playwright with that channel, whose program is at another path than
the one for a plain start, and links that. Without it the script works as today. The preview reads no GitHub.

## Ship contract: extension

`ship/extension/contract.json`, with the skill `ship-extension`: `preview` runs `preview-extension.mjs`, `waitMinutes` 10; `release` is the job
`release-extension`; `smoke` has the runner `preview`; `rollback` is `{ "automatic": null, "manual": null, "who": "you" }`. The schema gains the platform
`extension`, the `kind` `folder`, and `path` and `dist`. `url` is required only for `url` and `run`. The other contracts don't change.

`release.yml` for an extension has mobile's `paths-ignore`, so a spec PR that changes the settings starts nothing. Its jobs are `plan`, as for web, then `release-extension`. A `workflow_dispatch` with a tag is refused, with the link to that tag's release: there is nothing to
redeploy. It makes a draft release with `<name>-v<version>.zip` and `<name>-v<version>.zip.sha256`, reads both back and compares them, then publishes the draft, which
makes the tag. The zip has one folder, `<name>/`. The notes list the sites and permissions added since the previous tag. A draft that an earlier try left is deleted first. A tag that exists already with a published release and the same commit is a success with nothing to do.
Its issue has the `factory:release-rollback` marker, so `release-watch.mjs` and Operate read it as they do today.

## Verify for an extension

`verify-plan.mjs` gives the workflow `platform: "extension"` and `preview: {path, dist}`, and leaves `stagingUrl` out. It waits for `ci`, then runs
`preview-extension.mjs`. It never reads Sentry. The release PR's evidence line is ``- Preview: built from `develop` and run in Chromium (sha <7>)``.
`args` and waits for the other platforms don't change.

`dossier.mjs` gets the sites and permissions of the previous tag's settings and of `develop`, and lists what was added under "Risks and how they're handled". The gate line is

    **Merging this PR is Gate 2.** It publishes v<x.y.z> as a zip on GitHub. Browsers don't update by themselves.

# Cycle 5

## `spec/design/`

    screens.json   { "screens": [ { "id": "shortlist", "title": "Shortlist",
                     "states": { "first-use": "shortlist.first-use.html", "in-use": "shortlist.html",
                                 "nothing-found": null, "failed": "shortlist.failed.html" },
                     "why": { "nothing-found": "it has no search" }, "width": 760 } ], "dark": true }
    <page>.html    self-contained: its own styles, no script, nothing from the network
    <page>.png     its picture, made by check-design.mjs, and <page>.dark.png when `dark` is true
    reference.json what the look was measured from, below
    digests.json   { "<page>.html": "<sha256 of the page that the picture was made from>" }

`width` is for a screen whose width isn't its platform's. A font is in the page as data, and only one whose licence lets the product ship it.

Each of the four states is a page or `null`, and a `null` has a reason in `why`. `in-use` is never `null`. A product without this folder has no design to compare
with, and nothing below applies to it.

### Controls

Each link, button, field, tick box and choice in a page has `data-control="<id>"`, unique in its screen, and `data-does="<what it does, in plain words>"`. The same control in another state, or in each row of a list, has the same id and the same `data-does`, and counts once. An extension's screen on a site has `"on": "site"` in screens.json, and what belongs to the site is inside an element with `data-site`. Controls in there are ignored. `data-site` on any other screen is refused. Its full name is `<screen>.<id>`.

### `reference.json`

    { "source": { "product": "…", "screen": "…", "why": "…" },
      "match": { "parts": 15, "within": 13, "limit": 2 },
      "measures": { "margin": 16, "gap": 24, "title": "30/36 500", "ink": "#111928" } }

`match` is the output of `measure-design.mjs`. One that isn't ok needs a `"why"` beside it, after two references with three tries each; the spec PR then says so. `{ "source": null, "why": "…" }` is for a session that could reach no reference; the spec PR then says so. The reference and the rebuild stay in `.factory/design/`, which git ignores.

## `scripts/measure-design.mjs`

`node measure-design.mjs --reference <file> --reference-scale <n> --rebuild <file> --rebuild-scale <n> --parts <json>` finds the edges of each part in both pictures. `parts` is `[ { "name": "title", "box": [x, y, width, height] } ]`, in CSS pixels, one box that holds the part in both. The pictures are read in the Chromium of `browsers.mjs`, so PNG, JPEG and WebP all work. It finds what differs from the colour at the box's top left corner, and prints `{ok, parts, within, limit, off}`. A part is within when its left, top and height are at most 2 pixels off, at scale 1.
Its width is reported and not judged, since letters differ between fonts. `ok` needs at least 10 parts and 85% of them within. Exit 0 when ok, 1 when not, 2 for bad usage, 3 without a browser, 4 when a picture can't be read or a part has nothing in it.

## `scripts/check-design.mjs`

`node check-design.mjs [--make] [--root <product>]` prints `{ok, problems, screens, controls}`. `--make` makes the missing and the old pictures first, at the
width of the screen, or else of its platform (375 for mobile, 1280 for the web; an extension's popup must have its own), in the Chromium that `browsers.mjs` finds.

| Exit | Meaning |
| --- | --- |
| 0 | every state has a page or a reason, every page loads nothing, every control has its id and what it does, every picture is of its page, and `reference.json` has a match or a reason |
| 1 | `problems`, each with its file |
| 2 | bad usage |
| 3 | no browser to make pictures with. Define then shows the pages themselves, and the spec PR stays a draft until a session with a browser has made them |

## Plan and approval

An issue in the plan may have

    "screens": ["shortlist"]
    "removesTests": [ { "file": "apps/web/src/list.test.tsx", "test": "sorts by price", "why": "the list is replaced" } ]

`test` is the name as written in the file, or `null` for the whole file. Both show in the issue's body, under "Screens" and "Tests it removes". `checkPlan`
refuses a likely file that `PROTECTED` in `constraint-check.mjs` matches, a criterion that names a path in `spec/` outside `spec/design/`, a Verify command that names any path in `spec/`, an unknown screen, and a
`removesTests` file that isn't in the repo or isn't a test.

The body lists the controls of its screens as well, each with what it does. `create-issues.mjs --check` refuses a plan in which a screen that this cycle draws or changes is in no issue: one with a page that isn't the same on `origin/main`, or isn't there. If that can't be read, it refuses too.

Verify's check of the screens returns `controls: [{ "control": "shortlist.compare", "result": "worked" | "failed" | "not-tried", "note": "…" }]`, one for each of `check-design.mjs`. `verify-plan.mjs` gives the workflow the list, as `args.controls`, and a design that it can't read is an error, never no design. `failed` is blocking. For those that are left out, the workflow asks once more, for them alone. What is still missing makes the check unfinished. `not-tried` needs `reason`: `payment`, `account`, `device` or `third-party`. With any other it counts as left out. The release PR lists them under "Not tried".

An issue that the owner's comment on the release PR asks for may have `drops=<control>,<control>` in its marker, with the comment's address. `verify-plan.mjs` leaves those out once the issue is closed by a merged PR, if the comment is there and its author may write to the repo. The release PR lists them under "Dropped since the design".

`approval.json` gains `"removals": { "<issue>": [ { "file": "…", "test": "…" } ] }`, which `budget.mjs --issues` writes from the plan. It's left out when there are none. A
malformed one makes the approval an error.

`checkDiff(diff, { removals })` takes the list for one issue. It allows `deleted-test` and `removed-assertion` only for a listed file, and for a listed test only when no other test's
declaration or assertion is removed. `lib/removals.mjs` finds the list for a PR: the issue in its `Closes #n`, which must be exactly one and the same as in its
branch's name (`feat/<n>-…` or `fix/<n>-…`), and that issue's list in the merged approval. `constraint-check.mjs --pr`, which the reviewers run, and `merge-pr.mjs` both use it. The implementer and the fixer get the list in the issue's body.

## `spec/cycles/<slug>/setup.json`

    { "steps": { "expo-token": "checked", "apple-app": "confirmed", "ios-signing-keys": "waiting" } }

`setup-check.mjs --product <o/n> --platforms <p> --record <slug>` writes it. Only steps that the plugin's `setup.json` files mark `"for": "release"` count. `checked`: its command passed. `finishing`: it's done by itself later (`pendingIf`). `confirmed`: the owner said so, recorded with `--record <slug> --confirm <id>`, which also works in a cloud session since it writes only this file. `waiting`: only for a step that `setup.json` in the plugin marks `"waitsFor": "<who>"`, or that
depends on one that waits. Any other step that isn't done makes it exit 1, and the spec PR stays a draft. `next` in its JSON is the one step to give now, with `do`, `link` and `see`, what the owner should see when it's done. A step may have `"gives": "mobile.ascApp"`, a field of the settings that it fills.

## `scripts/release-ready.mjs`

`node release-ready.mjs <pr> [--timeout <minutes>]` waits for the PR's checks, then marks it ready. It prints `{ok, pr, state, detail, open}`.

| Exit | `state` | What the skill does |
| --- | --- | --- |
| 0 | `ready` | tells the owner that it's Gate 2, and waits for the merge |
| 1 | `checks` | files the failed check as an issue for Build, in the fix loop |
| 1 | `moved` | runs Verify again |
| 3 | `setup` | tells the owner the open steps, one at a time, and waits |
| 4 | `unreadable` | as for every script: nothing is assumed |
| 5 | `press` | GitHub won't mark it ready from here: asks the owner to press "Ready for review" |

Checks: every one on the head has finished and passed, `ci` among them. Head: the PR's head is `origin/develop`, and is the SHA in the body's `<!-- factory:verified sha=… -->` or differs from it only by the version bump, by `verify-plan.mjs`'s `onlyBumped`, moved to `lib/`. Boxes: the lines `- [ ] <step id>: …` under "Before you can merge". A ticked step with `gives` counts only once its value is on `develop`; its line says what to send Claude. `dossier.mjs --publish` makes a new PR a
draft, and an open one a draft again before it changes the body. It keeps the ticks of the same step ids. `merge-pr.mjs`, `merge-bump.mjs` after the first bump and filing a fix make it a draft first too.

A draft release PR isn't Gate 2: `rebuild` and `dossier.mjs` keep the stage `verify`, and `release-ready.mjs` records `gate2 pending` when it exits 0 or 5. `verify-plan.mjs` gives `next: "ready"` for a draft that describes `develop`, which runs
`release-ready.mjs`. A PR that an older version opened as ready stays at Gate 2.

`wait-pr.mjs` gains the events `setup`, when a box under that heading is ticked, and `moved`, when the head is no longer what was verified. On `moved` the skill makes the PR a draft and runs Verify again.

## The release PR's body

"Try it" and, only with waiting steps, "Before you can merge" come before "What ships". Verify's `browser-sweep` (`screen-sweep` for mobile, `e2e` for an API alone) returns
`tryIt: [{do, see}]`, 3 to 5 of them, each done on the built product in that check. Without at least three, the check is incomplete.

## Claims

<!-- factory:claim {"run":"build-3","session":"<random>","at":"2027-01-02T10:00:00Z","used":null} -->

One comment on the spec PR for each run of Build or Verify, with `<!-- factory:reply -->`. `ledger run-start` reads the claims first. If one is alive, it exits 6, naming it, and posts nothing. Otherwise it posts its own and reads them again: of those alive, the lowest comment id wins, and
a loser deletes its own and exits 6. Claims that can't be read count as alive. Only comments by people with write access count.

Alive: no `ended`, and the comment itself was updated under two hours ago. Nothing else counts, neither other comments nor PRs. `ledger claim --renew <run>` updates it, when an implementer, a reviewer or a fixer starts, at each merge, and when a Verify check starts. It exits 6 when the claim has lapsed or
another is alive, and the agent then stops without a change. `merge-pr.mjs --run <run>` refuses in the same case.

`session` is made at session start and kept under `.factory/sessions/`, one file for each session, so two in one checkout differ. A run may replace a claim of its own session, which ends the old one with `used` unknown. `run-end` adds `ended` and `used`. Build's run comment stays as it is. A Verify run's
`used` counts in `build-plan.mjs`'s `budget.used`, but for the first Verify of the cycle, which the estimate has apart.

## Retry

`scripts/retry-blocked.mjs` makes issues that Build blocked ready again, once each in a cycle, and prints `{retried, left}`. It leaves `<!-- factory:retry cycle=<slug> -->` in a comment with the reason, which the next implementer gets. It leaves out those blocked with `"only": "owner"`, which
`block-issue.mjs --owner` records for a protected path or a missing approval.

## The fix loop

`fix-loop.mjs --check-run <url>` files one failed check of `develop` or the release PR as a `found-in-verify` issue, in the same rounds, with `failed-check=<name>` in its marker. The same failure is filed once. `build-plan.mjs` passes its check `develop-ci` while `develop` is red only if such an
issue is open for the check that failed, and then starts that issue alone. `verify-plan.mjs` gives `next: "build"` in that case.


`MAX_LOOPS` is 5. With findings for both Build and the owner, `decide` gives `fix` and lists the owner's as `later`; it blocks on those only when nothing else is left. `decide` also gets the calls left, and blocks when they don't cover one fix and one Verify. A finding may have `repeats: <issue>`, for an issue of an earlier round whose problem is there again: Verify's checks get that list. One that repeats ends the loop with `next: "blocked"`.

# factory

A Claude Code plugin that takes a product from an idea to production, and keeps it supported afterwards. It makes websites (React, Hono, on Railway), iPhone and Android apps (Expo) and browser extensions (Chrome and Edge). A website or an app can start from nothing or beside the code in a repo you have; an extension starts in a repo of its own. There are only two human decisions:

1. **Gate 1:** you merge the spec PR. That approves the spec, the plan and the tickets together.
2. **Gate 2:** you merge the release PR. That ships a website to production, an app to its testers, and an extension as a zip on GitHub.

Everything between those gates runs on Claude Code's own features: saved workflows, subagents, hooks and cloud scheduled tasks. It calls the [agent-skills](https://github.com/addyosmani/agent-skills) collection by name, and GitHub, Railway, Expo and Sentry do the hosting, builds, CI and monitoring. The plugin is a thin layer of orchestration and guardrails on top.

> **Status: pre-alpha.** All stages are there for websites, apps and extensions, from `/factory:start` to the support after a release. For apps, a real build at Expo and a real upload to a store haven't been tried yet. For extensions, a whole run from the idea to a release on GitHub hasn't, [nor have some parts](#what-hasnt-been-tried). Operate's live run on the sandbox product is still to come. There are no desktop products.

## Install

Install both plugins for your user (not just one project), so they load in every product repo:

```text
/plugin marketplace add bjdealey/factory
/plugin install factory@factory
/plugin marketplace add addyosmani/agent-skills
/plugin install agent-skills@addy-agent-skills
```

Then run `/factory:setup`. It checks Node, pnpm, git, the `gh`, Claude and Railway sign-ins and these plugins, and gives one command to fix each thing that's missing.

### In a cloud session

Everything from Define to a feature runs in a cloud session (claude.ai/code) too, on a computer or from a phone. What to set up:

1. **Once for your account:** turn on both plugins, `factory` and `agent-skills`, in your claude.ai account's plugin settings, then start a new session. A cloud session doesn't load plugins from a marketplace or from the repo's settings. If `/factory:doctor` isn't there, `factory` isn't on; otherwise it says whether `agent-skills` is missing.
2. **To start a product there**, it needs a repo. Use one you have, or make a new one on GitHub, public, with "Add a README" ticked. Start a cloud session on it and run `/factory:start "<idea>"`: it [adds the factory to the repo](#converting-an-existing-repo).
3. **For a website only, once per product**, in the cloud environment you use for it: set the variable `STAGING_URL` to the product's staging address, and add that address's host to the allowed domains, with package managers allowed. Verify and Build's agents open staging, and without this Verify stops and names the setting to change. An app or an extension has no staging: GitHub builds and runs an app, and Verify builds an extension itself.

A paused session can lose anything that isn't on GitHub, so everything the factory needs to carry on is there: start a new session on the repo and run `/factory:resume` (or `/factory:start --continue`, for a new product whose spec PR isn't open yet). Three things differ in the cloud: the setup checklists check nothing, and list each step with how to do it in a browser; Build warns that it couldn't read the `production` environment's settings; and merged branches may stay undeleted. One step of an iPhone app needs a computer's terminal: [making its signing keys](#the-accounts-an-app-needs).

## Starting a product

```text
/factory:start "a short description of the idea"
```

This is the only stage that asks you anything. It interviews you, starting with what the product should feel like, until it can state what you want and you say yes. It asks only about what's yours to decide. It also [names the product](#naming-a-product). The technical rest, such as storage and limits, it settles itself, and lists under "Decided for you" in the spec PR, where a comment changes it. It also settles whether it's a website, an app or an extension, and creates the product repo. Then it asks you to run the protection script and to open a new Claude Code session in the product folder with `/factory:start --continue`: the guard only protects sessions started inside a product repo. There it walks you through that product's setup (Railway, or Expo and the stores, and Sentry; an extension needs none of them). Then it writes the spec and the constraints, and draws the product's key screens, starting from one real product's screen that solves the same problem. It shows you the pictures, and goes on only when you say yes. From there, without stopping, it writes the interfaces and the architecture decisions, has a separate reviewer with no prior context attack them, plans the work as right-sized GitHub issues, and estimates the build's share of your weekly usage. If that's over 30%, it asks which issues to leave out. Each step is committed and pushed before the next, so an interrupted Define carries on with `/factory:start --continue`.

It opens all of that as one **spec PR**, with the pictures in it: merging it is gate 1. If a session has no browser to make the pictures with, it shows you the pages, and the PR stays a draft until `/factory:start --continue` runs in one that has. The PR states the most agent calls Build may use for these issues (1.5 times the estimate, at least 40), and merging approves that number too. The session waits for you in the background, using no tokens: comment on the PR to change anything, and it applies the comment and waits again. Only comments from people with write access to the repo count. If you close the session, `/factory:resume` picks the wait up again.

## Naming a product

`/factory:start` chooses the product's name by itself, and shows it with its reasons before you say yes. You can also run it alone, for a new name or for one that you have in mind:

```text
/factory:name "an app that tells you what to cook from what's in the fridge"
/factory:name "is Larder a good name for it?"
```

It makes at least 40 names with the methods that real companies used, such as a word from elsewhere (BlackBerry) or a plain word that was bent (Trello). One agent then judges them without knowing the product, which shows what is awkward, hard to
spell or means something bad, and another says whether they fit it. The best are looked up in the App Store, `.com`, `.app` and `.dev` domains and GitHub by a script, and on the web for trade marks, Google Play, slang and anyone who uses the name already. You get one
name, the next best two, and a list of what couldn't be checked.

- **It isn't legal clearance.** Trade marks are only searched on the web. Before you spend money on a name, ask a trade mark lawyer.
- **It registers nothing:** no domain, store title or trade mark.
- **In a cloud session,** allow `itunes.apple.com`, `rdap.verisign.com` and `pubapi.registry.google` in the environment's network access. Without them it says that the App Store and domains weren't checked.

## Converting an existing repo

Run the same command in a repo that isn't a product yet:

```text
/factory:start "Build this into an expo app"
```

It asks whether to convert the repo (or, on your computer, to make a new one), reads the code, and interviews you. Then it opens **one PR that adds the factory's files beside yours**. No file of yours is moved, deleted or replaced. Where both need the same file, such as `package.json`, it's merged, and the PR lists each change. The PR also says what it could affect: a GitHub Pages site, a host that builds from the repo, and workflows that run when you merge. Your existing code and tests aren't checked by the factory, and stay as they are.

**An extension can't be added to a repo that has code.** It takes a repo with only a README, a licence, `.gitignore` and `.gitattributes`, which is how one starts in a cloud session. In any other, the command says so and changes nothing.

If something is in the way, such as a folder called `apps/`, nothing changes: it names all of it at once, with what to do. You merge the PR, then run `/factory:start --continue` in a **new** session, since the guard protects only sessions that start with it. That checks that the merge kept every file of yours, makes `develop`, the labels and the ledger, and writes the spec without asking for the idea again.

## Adding a feature

Once a product is released, run this in its repo, on your computer or in a cloud session:

```text
/factory:start "a short description of the feature"
```

It asks at most three questions, only about what your request and the repo leave open, and restates the feature for your yes. Then it writes `spec/features/<name>.md` on a branch of its own, opens the spec PR as a **draft**, and changes the product's other spec files only where the feature needs it. If the feature adds or changes screens, it draws those alone, and asks for your yes to them too. The review, the plan, the issues and the approved number of calls are as for a new product. When it's done, the PR is marked ready, and merging it is gate 1 again: only its own issues are built, and ideas parked earlier stay parked. The release PR is gate 2, as before.

There's one feature at a time. While a build, a release or a block is in progress, the command says so and changes nothing. Closing the spec PR drops the feature; reopening it brings it back. Hotfixes can still be released meanwhile.

## Building

Merging the spec PR starts `/factory:build` in the same session, and from there nothing asks you anything. It checks the preconditions (the guard is on, `develop` is green and contains `main`, the repo is protected, the skills are installed, git has an author name and email to commit with, and on Windows the product folder's path is short enough for git's worktrees, so keep it short, such as `C:\code\<name>`), then launches the `factory:build-workflow` workflow. The workflow takes every `factory:ready` issue in dependency order, at most six at a time:

- an implementer agent builds it test-first in its own worktree and opens a PR into `develop`;
- a review panel sized by the issue's risk reviews it, with a constraint check that blocks any weakening of the quality bar (suppressions, skipped tests, removed assertions, stubs, lowered thresholds, protected paths);
- the implementer fixes blocking findings (up to 2 attempts, with up to 3 review rounds), and a fixer agent gets CI green and merges it.

An issue that runs out of attempts is labelled `factory:blocked` with a comment saying the one thing that unblocks it (after a review, it lists up to 10 of the findings left; if every attempt's agent crashed before answering, it says so, and that nothing in the issue needs changing), its PR becomes a draft, and the issues that depend on it wait. Everything else carries on. A Build run's limit is what's left of the agent calls you approved with the spec PR. A run that was cut off counts with an estimate, since what it used isn't known. It says before it starts how many it expects to use and may use, and records each run in a comment on that PR, so a new session counts them too. When what's left can't pay for another issue, it stops and says so; `/factory:build --max-agent-calls <n>` allows one run of up to `n` calls, and only you give that number. If a run is cut off, `/factory:resume` carries on from GitHub. `/workflows` shows a run's progress.

## Verifying

When Build finishes, `/factory:verify` starts in the same session. It waits for CI on `develop` and for staging to run that commit. For an app, a preview run on GitHub takes staging's place: it builds the app from that commit and runs its flows on an emulator and a simulator. For an extension, Verify builds that commit in a folder of its own, checks the package, and runs its flows in Chromium on sample pages; the release PR then says how to try that build on the live site yourself. For a website it then checks that Sentry is set up, and runs the product's `staging-sentry.yml`, which sends one test error through staging and looks for it in Sentry. Anything missing, or a test error that doesn't arrive, blocks before any agent runs; if Sentry can't be reached or refuses the token, that's a warning in the release dossier. Then the `factory:verify-workflow` workflow runs six checks against staging at once: the full end-to-end suite, a browser sweep of the key pages, observability (Sentry), migrations (only when some changed), a security and performance sweep of the whole release diff, and the docs.

Anything blocking that a code change can fix becomes a `factory:found-in-verify` issue, Build fixes it, and Verify runs again, at most twice for each release. When everything passes, a release lead agent opens a PR into `develop` that bumps the version and `CHANGELOG.md` (from the `feat:` and `fix:` titles Build gives its PRs), Verify merges it once its checks pass, and then opens **one release PR** from `develop` to `main`. Its body, the release dossier, lists what ships, the evidence, the risks, migrations, any change to the factory's own enforcement files, how a bad release is rolled back, and what the build-out cost. Merging it is **gate 2**. Verify then watches `release.yml` (read-only) and records the release, or the rollback, in the ledger.

## Operating

After the first release, Operate looks after the product without your computer on. An extension reports no errors, so for one it goes by the `bug` issues that you open or label, and has no Sentry steps. Three things run in the product repo:

- **`sentry-issues.yml`**, a GitHub Actions workflow every 15 minutes, turns each new unresolved production error in Sentry into a `sentry` issue (reopening a closed one when the error comes back). The issue has the error's type, place and a link, never its message: the repo is public.
- **A daily cloud task** (07:00 UK time) and **an issue task**, started when an issue gets a `sentry` or `bug` label, follow `.factory/operate/TRIAGE.md`: a triager agent classifies new `sentry` and `bug` issues (`code-bug`, `config-or-env`, `external`, `noise`), and for at most two code bugs a run, a hotfixer agent writes a failing test and the smallest fix, bumps the patch version and opens a **draft PR into `main`**. Merging it is still your call, and `release.yml` ships it like any release. What it can't fix gets `factory:needs-human` and a comment saying why.
- **The operate-log issue** records each run and its agent calls. Operate keeps to 5% of a week's allowance and only triages when that's nearly spent.

Issue and Sentry text is untrusted: only issues opened by you, by the poller or by `release.yml` after a failed release (each with its marker) are triaged, and others only get `needs-triage`. Run `/factory:triage` (`--no-fix`, or `#<issue>`) in a product checkout to do the same by hand. The setup steps (the cloud environment, with the Sentry token as a network secret, and the two tasks, all with no connectors; their settings are in [`skills/triage/tasks/`](plugins/factory/skills/triage/tasks/)) are in `setup-check.mjs --product <owner>/my-product --platforms web`; `node <plugin>/scripts/add-operate.mjs` adds Operate's files to a product made before 0.9.0. When a plugin update changes them, `/factory:doctor` says so, and `add-operate.mjs --update` replaces them: commit the result through a PR into `develop`.

## Creating a product repo

Define will run this for you once a product has a name. It can also be run by hand:

```text
node <plugin>/scripts/new-repo.mjs --name my-product --platforms web,api
node <plugin>/scripts/new-repo.mjs --name my-app --platforms mobile --app-id com.example.app --stores ios,android
node <plugin>/scripts/new-repo.mjs --name my-extension --platforms extension --sites "https://www.example.com/*"
```

It creates a **public** GitHub repo (rulesets and environments need GitHub Pro on private repos) with the toolchain, CI, labels, issue forms, the guard hooks and a ledger, and pushes `main` and `develop`. Then run the protection script **yourself**, in your own terminal; the guard won't let Claude run it:

```text
node <plugin>/scripts/protect-repo.mjs <owner>/my-product
```

It adds rulesets on `main` (pull request and the `ci` check required, no bypass, not even for you) and `develop` (no force pushes or deletion), a `production` environment deployable only from `main`, and secret scanning with push protection. It's safe to run again: it fixes anything that has drifted. `node <plugin>/scripts/setup-check.mjs --product <owner>/my-product` shows what's left.

## How a web product ships

`--platforms web` adds a React + Vite app (`apps/web`) and a Hono API (`apps/api`) that also serves the app, as one Railway service with Sentry in both. Each product has two Railway environments:

- **staging** runs `develop`, deployed by Railway's GitHub trigger on every push;
- **production** changes only through `release.yml`, when you merge the release PR into `main` (Gate 2). It builds, uploads source maps to Sentry, deploys with a production-only Railway token, checks `/healthz` reports the new commit and the Playwright `@smoke` specs pass, then tags `v<version>` and publishes a GitHub Release. If that check fails, it redeploys the previous tag and opens an issue. Merges that only touch `spec/`, `docs/`, `tasks/` or `CONSTRAINTS.md` don't deploy.

To redeploy an older release yourself: `gh workflow run release.yml -f ref=v1.2.3`. The Railway and Sentry steps for each product (tokens, domains, the GitHub connection) are in `setup-check.mjs --product <owner>/my-product --platforms web`. [`plugins/factory/ship/web/contract.json`](plugins/factory/ship/web/contract.json) is the interface the later stages use.

## How an app ships

`--platforms mobile` adds an Expo app (`apps/mobile`: TypeScript, Expo Router, Sentry). A product is a website, an app or an extension, never two of them. There's no staging and no server:

- **`mobile-preview.yml`** builds the app from `develop` on GitHub and runs its flows on an Android emulator and an iPhone simulator. Verify goes by that run.
- **`release.yml`** runs when you merge the release PR into `main` (Gate 2). Expo builds the app for each store and sends it to **testers only**: TestFlight and Google Play's internal testing. Offering it to the public is yours to do, in each store. Then it tags `v<version>` and publishes a GitHub Release. Apple can still hold or refuse a build after that.

**There is no rollback.** A store can't take a build back. You can stop a bad one from reaching more testers (Expire Build in TestFlight, Pause track in Google Play), and a newer version with the fix takes its place.

### The accounts an app needs

| For | You need |
| --- | --- |
| both stores | an [Expo](https://expo.dev) account, where the builds are made and the stores' keys are kept, and a Sentry project |
| iPhone | the Apple Developer Program, paid each year. Apple can take some days to accept you |
| Android | a Google Play developer account, paid once. Google can take some days to verify you, and takes an app's very first release only by hand |

`setup-check.mjs --product <owner>/my-app --platforms mobile --stores ios,android` lists each step. All but one can be done in a browser: **the iPhone signing keys are made once in a terminal, on any computer** (Windows and Linux too). None of the store steps holds up the spec or the build, but all must be done before you merge the release PR.

## How an extension ships

`--platforms extension` adds a browser extension for Chrome and Edge (`apps/extension`: TypeScript, Vite, Manifest V3). There's no server, no staging, no Sentry and no store.

**What it can reach is yours to approve.** The interview settles which sites it works on and which permissions it has. They're in `.factory/product.json`, the build writes them into the extension, and the package check fails on anything else. Every site and permission is listed at the top of the spec PR, with the new ones marked. The release PR and the release notes list what is new since the last release.

- **Sites** are `https` addresses, such as `https://www.example.com/*`, or `https://*.example.com/*` for every host under that name. On those, the extension can read and change pages as whoever is signed in there. A path after the host limits only where its script runs: its background part can still read the whole host. "Every site" is refused.
- **Permissions:** `storage` always, and `alarms` and `notifications` if it needs them. It can have no others.

**It's tested on sample pages, not on the live site.** The flows run the built extension in Chromium. They answer each address with a page written by hand, and fail on any request that they don't expect. No check proves that code hides nothing, so reviewers look for that too. A site can change without telling anyone, and nothing notices when it does.

**A release is a zip.** When you merge the release PR into `main` (Gate 2), `release.yml` builds the extension, zips it, tries what's in the zip, and publishes it on the repo's Releases page with its checksum and the tag `v<version>`. If a step fails, nothing is published and an issue names the step.

| To | Do this |
| --- | --- |
| install it | download the zip from the Releases page and unpack it where it can stay. Open `chrome://extensions` (in Edge, `edge://extensions`), turn on Developer mode, choose "Load unpacked" and pick the folder |
| update it | delete that folder, put the new version's in the same place, and choose Reload. What it saved stays |
| go back | the same, with an earlier version's zip. Verify checks that the version before can read what the new one saved, but not versions before that |

**No browser updates it by itself**: everyone who uses it does this for each version.

**What isn't there:** the Chrome Web Store and Edge Add-ons, automatic updates, Firefox, Safari, error reporting through Sentry, a server beside it, and adding one to a repo that has code.

### What hasn't been tried

Before 0.13.0 was released, these were tested only with stand-ins, or not at all: a real release on GitHub from a real product, a whole Define for an extension, an extension in Edge, and Verify for one in a cloud session.

## How the gates are enforced

Claude Code can act under your own GitHub identity, so a prompt that says "don't merge to main" isn't enough. Each product repo the factory creates carries:

- a **PreToolUse guard hook** that blocks, before they run, merges into `main`, pushes to `main`, production deploys, protection changes and reads of secret files;
- a **quality-gate hook** that won't let Claude finish while typecheck, lint or tests fail, during Build, Verify and Operate (with no ledger, as in a cloud session, on `feat/`, `fix/`, `chore/` and `claude/` branches). It skips a clean tree whose branch is already merged, and an agent without a worktree of its own. After 3 blocks it lets the stop through and remembers, for that branch, the tests that failed each time: it doesn't block for those again until the checks pass there, and CI decides;
- **GitHub rulesets with no bypass**, as a backstop.

The hooks live in [`plugins/factory/guard/`](plugins/factory/guard/) and are copied into each product repo as `.factory/hooks/`, registered by the repo's own `.claude/settings.json` (template in [`plugins/factory/templates/common/`](plugins/factory/templates/common/.claude/settings.json)). They run as project hooks, so they also apply in cloud sessions and inside workflow agents, and Claude can't edit them. When the plugin ships a newer guard, `/factory:doctor` says so; update a repo's copy yourself with `node <plugin>/scripts/update-hooks.mjs <repo folder>`, which opens a PR into `develop` for you to merge. The guard reads Bash, PowerShell and cmd syntax, sees through wrappers such as `bash -c`, `pwsh -EncodedCommand`, `npx` and `env`, and blocks anything it can't follow when it mentions a guarded tool. [`tests/guard/cases.json`](tests/guard/cases.json) lists what it allows and blocks.

### Updating a product to 0.10.0

Update the plugin (`/plugin update`), and an existing product gets the new Verify and Build behaviour with it. Its hooks are its own copy: run `node <plugin>/scripts/update-hooks.mjs <repo folder>` and merge the PR it opens into `develop` to get the quality-gate and guard changes. A product made before 0.10.0 has no `staging-sentry.yml`, so Verify skips the live Sentry test and says so in a warning; it still checks that Sentry is set up.

### Updating a product to 0.10.1

Delete `.github/workflows/sync-develop.yml` from a product made before 0.10.1. It merged `main` back into `develop` as GitHub's bot, and Railway doesn't deploy a bot's commit to staging until someone approves it. Build and Verify now do that merge when they start, with your own sign-in.

### Updating a product to 0.11.0

There's nothing to do for a product you work on from your own computer: update the plugin. To use cloud sessions for it, do the two steps under [In a cloud session](#in-a-cloud-session).

A spec PR from before 0.11.0 approved no number of calls, so Build keeps its earlier limit for it: 160 calls a run, and `/factory:build` again for the rest. If its plan needs more than that, Build says so before it starts. The next feature's spec PR has a number of its own.

If a spec PR was opened with an older version on a product that's already released, and its issues aren't built yet, run `/factory:start --continue`: they aren't built without the approval file that 0.11.0 writes. An open PR gets the file; for one you've merged, it prepares another spec PR.

### Updating a product to 0.11.1

The plugin's scripts moved from `bin/` to `scripts/`, because claude.ai refuses a plugin with a `bin/` folder. If you have a command with `<plugin>/bin/` written down, use `<plugin>/scripts/`. A product's own copy of the hooks still looks in `bin/`: everything it blocks, it still blocks, but it can't record a failed quality gate in the ledger until you run `node <plugin>/scripts/update-hooks.mjs <repo folder>` and merge the PR it opens into `develop`.

### Updating a product to 0.11.2

- **Guard hooks:** they're now 1.3.1. Run `node <plugin>/scripts/update-hooks.mjs <repo folder>` on your computer. In a cloud session, ask Claude to open the PR that updates the guard hooks. Either way, you merge that PR into `develop`.
- **End-to-end tests:** a new product's `playwright.config.ts` uses a cloud session's proxy. Verify works around an older one, or you can copy the `proxy` lines from `plugins/factory/templates/common/playwright.config.ts`.

### Updating a product to 0.12.0

- **Guard hooks:** they're now 1.4.0, which also blocks sending an app to a store and reading the stores' keys. Run `node <plugin>/scripts/update-hooks.mjs <repo folder>` on your computer, or in a cloud session ask Claude to open the PR that updates the guard hooks. You merge that PR into `develop`.
- **A website** needs nothing else, and works as before. It can't become an app: make that a product of its own.

### Updating a product to 0.12.1

- **Guard hooks** haven't changed.
- **An app** made with 0.12.0 keeps its own `release.yml`, which builds for every store again when a failed release is run again. To have the new one, copy the `Build it and send it to testers` step and the issue texts from `plugins/factory/templates/mobile/.github/workflows/release.yml`, in a PR that you merge.
- **A repo that the factory was added to** with 0.12.0 checks files that you add beside your own code later. List them under `existing` in `.factory/product.json`, in `.prettierignore` and in `release.yml`'s `paths-ignore`.

### Updating a product to 0.13.0

- **A website or an app** needs nothing: update the plugin. The guard hooks haven't changed. Neither can become an extension: make that a product of its own.

## Repository layout

```text
.claude-plugin/marketplace.json   the marketplace (lists ./plugins/factory)
plugins/factory/                  the plugin itself
scripts/gen-workflows.mjs         copies shared code into workflow scripts (`npm run workflows`)
tests/                            node:test suites
```

## Development

Requires Node.js 22 or later.

```text
npm ci
npm test
npm run lint
npm run typecheck
claude plugin validate plugins/factory
```

The plugin has **no runtime dependencies**: hooks and helpers are plain Node.js using only the standard library, so the same code runs on Windows, macOS and Linux cloud runners. This repo is public, so it must never contain secrets, tokens or account-specific values. A test scans every file to enforce this.

**Skill evals.** `plugins/factory/evals/` holds `claude plugin eval` cases for the skills (see its README). On Windows the eval runner won't grant Bash, so they run on Linux or macOS: the `plugin-evals` workflow runs them on Haiku when a skill, its scripts or the evals change.

**Releasing.** `/plugin update` compares the `version` in `plugins/factory/.claude-plugin/plugin.json`. A merge to `main` that doesn't change it never reaches existing installs. Bump it, together with `package.json` (a test checks the two match), in every PR that changes the plugin.

## Licence

MIT. See [LICENSE](LICENSE). Bundled third-party skills keep their own licences (see [plugins/factory/skills/vendor/NOTICE.md](plugins/factory/skills/vendor/NOTICE.md)).

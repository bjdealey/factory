# factory

A Claude Code plugin that takes a web product from an idea to production, and keeps it supported afterwards, with only two human decisions:

1. **Gate 1:** you merge the spec PR. That approves the spec, the plan and the tickets together.
2. **Gate 2:** you merge the release PR. That ships to production.

Everything between those gates runs on Claude Code's own features: saved workflows, subagents, hooks and cloud scheduled tasks. It calls the [agent-skills](https://github.com/addyosmani/agent-skills) collection by name, and GitHub, Railway and Sentry do the hosting, CI and monitoring. The plugin is a thin layer of orchestration and guardrails on top.

> **Status: pre-alpha.** Milestone 1 (web products on Railway) is being built. So far there are `/factory:status`, `/factory:doctor`, `/factory:resume` and `/factory:setup`, a short summary at the start of each session in a factory product, the guard and quality-gate hooks, the scripts that create and protect a product repo, the web template with its Railway release path, `/factory:start`, which runs Define up to gate 1 for a new product or for a feature on a released one, `/factory:build`, which builds every issue into `develop` after it, `/factory:verify`, which checks `develop` on staging and opens the release PR (gate 2), and Operate, which triages production errors and bug reports after a release and opens draft hotfix PRs (`/factory:triage` runs it by hand). Operate's live run on the sandbox product is still to come.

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

A new product starts on your own computer: creating and protecting its repo, and connecting Railway and Sentry, need your sign-ins there. From then on, Define, Build, Verify and new features also run in a cloud session (claude.ai/code) on the product's repo. Two things to set up:

1. **Once for your account:** turn on both plugins, `factory` and `agent-skills`, in your claude.ai account's plugin settings, then start a new session. A cloud session doesn't load plugins from a marketplace or from the repo's settings. If `/factory:doctor` isn't there, `factory` isn't on; otherwise it says whether `agent-skills` is missing.
2. **Once per product**, in the cloud environment you use for it: set the variable `STAGING_URL` to the product's staging address, and add that address's host to the allowed domains, with package managers allowed. Verify and Build's agents open staging, and without this Verify stops and names the setting to change.

A paused session can lose anything that isn't on GitHub, so everything the factory needs to carry on is there: start a new session on the repo and run `/factory:resume` (or `/factory:start --continue`, for a new product whose spec PR isn't open yet). Three things differ in the cloud: `/factory:setup` and the setup checklists only say that they need your computer; Build warns that it couldn't read the `production` environment's settings; and merged branches may stay undeleted.

## Starting a product

```text
/factory:start "a short description of the idea"
```

This is the only stage that asks you anything. It interviews you until it can state what you want and you say yes, and creates the product repo. Then it asks you to run the protection script and to open a new Claude Code session in the product folder with `/factory:start --continue`: the guard only protects sessions started inside a product repo. There it walks you through that product's setup (Railway, Sentry). Then, without stopping, it writes the spec, the constraints, the interfaces and the architecture decisions, has a separate reviewer with no prior context attack them, plans the work as right-sized GitHub issues, and estimates the build's share of your weekly usage. If that's over 30%, it asks which issues to leave out. Each step is committed and pushed before the next, so an interrupted Define carries on with `/factory:start --continue`.

It opens all of that as one **spec PR**: merging it is gate 1. The PR states the most agent calls Build may use for these issues (1.5 times the estimate, at least 40), and merging approves that number too. The session waits for you in the background, using no tokens: comment on the PR to change anything, and it applies the comment and waits again. Only comments from people with write access to the repo count. If you close the session, `/factory:resume` picks the wait up again.

## Adding a feature

Once a product is released, run this in its repo, on your computer or in a cloud session:

```text
/factory:start "a short description of the feature"
```

It asks at most three questions, only about what your request and the repo leave open, and restates the feature for your yes. Then it writes `spec/features/<name>.md` on a branch of its own, opens the spec PR as a **draft**, and changes the product's other spec files only where the feature needs it. The review, the plan, the issues and the approved number of calls are as for a new product. When it's done, the PR is marked ready, and merging it is gate 1 again: only its own issues are built, and ideas parked earlier stay parked. The release PR is gate 2, as before.

There's one feature at a time. While a build, a release or a block is in progress, the command says so and changes nothing. Closing the spec PR drops the feature; reopening it brings it back. Hotfixes can still be released meanwhile.

## Building

Merging the spec PR starts `/factory:build` in the same session, and from there nothing asks you anything. It checks the preconditions (the guard is on, `develop` is green and contains `main`, the repo is protected, the skills are installed, git has an author name and email to commit with, and on Windows the product folder's path is short enough for git's worktrees, so keep it short, such as `C:\code\<name>`), then launches the `factory:build-workflow` workflow. The workflow takes every `factory:ready` issue in dependency order, at most six at a time:

- an implementer agent builds it test-first in its own worktree and opens a PR into `develop`;
- a review panel sized by the issue's risk reviews it, with a constraint check that blocks any weakening of the quality bar (suppressions, skipped tests, removed assertions, stubs, lowered thresholds, protected paths);
- the implementer fixes blocking findings (up to 2 attempts, with up to 3 review rounds), and a fixer agent gets CI green and merges it.

An issue that runs out of attempts is labelled `factory:blocked` with a comment saying the one thing that unblocks it (after a review, it lists up to 10 of the findings left; if every attempt's agent crashed before answering, it says so, and that nothing in the issue needs changing), its PR becomes a draft, and the issues that depend on it wait. Everything else carries on. A Build run's limit is what's left of the agent calls you approved with the spec PR. A run that was cut off counts with an estimate, since what it used isn't known. It says before it starts how many it expects to use and may use, and records each run in a comment on that PR, so a new session counts them too. When what's left can't pay for another issue, it stops and says so; `/factory:build --max-agent-calls <n>` allows one run of up to `n` calls, and only you give that number. If a run is cut off, `/factory:resume` carries on from GitHub. `/workflows` shows a run's progress.

## Verifying

When Build finishes, `/factory:verify` starts in the same session. It waits for CI on `develop` and for staging to run that commit. For a web product it then checks that Sentry is set up, and runs the product's `staging-sentry.yml`, which sends one test error through staging and looks for it in Sentry. Anything missing, or a test error that doesn't arrive, blocks before any agent runs; if Sentry can't be reached or refuses the token, that's a warning in the release dossier. Then the `factory:verify-workflow` workflow runs six checks against staging at once: the full end-to-end suite, a browser sweep of the key pages, observability (Sentry), migrations (only when some changed), a security and performance sweep of the whole release diff, and the docs.

Anything blocking that a code change can fix becomes a `factory:found-in-verify` issue, Build fixes it, and Verify runs again, at most twice for each release. When everything passes, a release lead agent opens a PR into `develop` that bumps the version and `CHANGELOG.md` (from the `feat:` and `fix:` titles Build gives its PRs), Verify merges it once its checks pass, and then opens **one release PR** from `develop` to `main`. Its body, the release dossier, lists what ships, the evidence, the risks, migrations, any change to the factory's own enforcement files, how a bad release is rolled back, and what the build-out cost. Merging it is **gate 2**. Verify then watches `release.yml` (read-only) and records the release, or the rollback, in the ledger.

## Operating

After the first release, Operate looks after the product without your computer on. Three things run in the product repo:

- **`sentry-issues.yml`**, a GitHub Actions workflow every 15 minutes, turns each new unresolved production error in Sentry into a `sentry` issue (reopening a closed one when the error comes back). The issue has the error's type, place and a link, never its message: the repo is public.
- **A daily cloud task** (07:00 UK time) and **an issue task**, started when an issue gets a `sentry` or `bug` label, follow `.factory/operate/TRIAGE.md`: a triager agent classifies new `sentry` and `bug` issues (`code-bug`, `config-or-env`, `external`, `noise`), and for at most two code bugs a run, a hotfixer agent writes a failing test and the smallest fix, bumps the patch version and opens a **draft PR into `main`**. Merging it is still your call, and `release.yml` ships it like any release. What it can't fix gets `factory:needs-human` and a comment saying why.
- **The operate-log issue** records each run and its agent calls. Operate keeps to 5% of a week's allowance and only triages when that's nearly spent.

Issue and Sentry text is untrusted: only issues opened by you, by the poller or by `release.yml` after a failed release (each with its marker) are triaged, and others only get `needs-triage`. Run `/factory:triage` (`--no-fix`, or `#<issue>`) in a product checkout to do the same by hand. The setup steps (the cloud environment, with the Sentry token as a network secret, and the two tasks, all with no connectors; their settings are in [`skills/triage/tasks/`](plugins/factory/skills/triage/tasks/)) are in `setup-check.mjs --product <owner>/my-product --platforms web`; `node <plugin>/scripts/add-operate.mjs` adds Operate's files to a product made before 0.9.0. When a plugin update changes them, `/factory:doctor` says so, and `add-operate.mjs --update` replaces them: commit the result through a PR into `develop`.

## Creating a product repo

Define will run this for you once a product has a name. It can also be run by hand:

```text
node <plugin>/scripts/new-repo.mjs --name my-product --platforms web,api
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

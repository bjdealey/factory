# Spec: factory self-improvement, cycle 3

## Objective

The factory can take an existing repo, from a cloud session, to a mobile app in testers' hands. Today it
can't start in that repo or that session, and has nothing to build, check or ship a mobile app with.

The contracts are in [interfaces.md](interfaces.md). "Cloud" means a Claude Code cloud session.
"Existing code" means what a repo held before the factory was added to it.

## What was measured (30 December 2026)

| Fact | How it is known |
| --- | --- |
| `setup-check.mjs` exits 1 in every cloud session, and Define's step 0 needs it to pass | run |
| `new-repo.mjs` and the ledger accept `mobile` and `desktop`, but no template exists: they are skipped in silence | read |
| `pocket-music-player` serves a live GitHub Pages site from its root | GitHub API |
| The cloud can read a run's jobs and logs, but not download its artifacts | tried on this repo |
| The cloud has no Android emulator (`/dev/kvm` is missing) and can't reach Expo's own service | tried |
| A repo with the factory's settings can't be created from the cloud; pushing a new branch works | cycle 2 |
| Expo SDK 58 is current. `jest-expo` 58 wants React Native 0.88, not npm's newest | npm |
| The cloud can create a label through REST; only the factory's own code refuses it | GitHub answered "already exists" to a test call |

From Expo's and Sentry's documentation, not tried:

- `eas build` and `eas submit` run in CI with a token and signing keys stored at Expo, and put a build in
  TestFlight or on Google Play's internal track.
- **iOS signing keys and the App Store Connect key are set up once, in an interactive terminal.** No way to do it only in
  a browser was found.
- Expo's Android guide says that `eas submit` can make an app's first release. An older tutorial of
  Expo's says that the first one must be uploaded by hand.
- Source maps are uploaded during the build at Expo, with a token stored there.

## Requirements

### R1 A mobile platform

1. `--platforms mobile` makes a product with one Expo app in `apps/mobile` (TypeScript, Expo Router) and
   `packages/shared`. It starts, shows the product's title, and reports errors to Sentry once a DSN is set.
2. `pnpm factory:check`, `pnpm build` and `ci` pass on a fresh render. App tests run on `jest-expo`,
   and shared code keeps Vitest. The quality gate still runs only the tests that a change affects, and
   the constraint check covers the app's tests too. The gate's memory of tests it gave up on reads Vitest only, so
   it doesn't cover app tests: the gate is stricter there, not weaker.
3. `new-repo.mjs` refuses `desktop`, `api` without `web`, and `mobile` together with `web` or `api`, by name, before it
   creates anything. `web` and `web,api` work as today.
4. The app's identifier (`com.example.name`) and its stores (`ios`, `android` or both) are chosen in the
   interview, because an identifier can't change once a store has it. They are in the product's settings.
5. `mobile` is an area wherever `web` is: plan, issues, labels, findings. A high-risk mobile issue gets the
   accessibility reviewer, and the call estimates count it.
6. The product's settings are committed, which today they aren't: `.gitignore` hides them. A product made before 0.12.0
   may lack them on GitHub, and then everything works as it does today.

### R2 Checking a mobile app without a staging address

1. Every push to `develop` runs `mobile-preview.yml`: a release build for each chosen store's platform on
   GitHub's own machines, installed on an Android emulator and an iOS simulator, where the `@smoke` flows
   run. It uses no Expo build, no store account and no secret, and uploads no source maps.
2. The run's log lists each flow: passed or failed, the screens it opened, the uncaught errors the app logged, and the
   commit the app itself reports. Screenshots are kept as an artifact for the owner. No check depends on an artifact.
3. `preview-mobile.mjs` waits for that run on `develop` HEAD and answers like `preview-web.mjs` does. A
   build that failed, or a run that tested another commit, is not ready.
4. For a mobile product, Verify asks this instead of staging. Its six checks stay, with two changed: end to
   end reads the run's flows, and the browser sweep becomes a screen sweep: every key screen in the
   spec has a flow that opened it, and no flow logged an uncaught error.
5. A mobile product's Sentry check says whether Sentry is set up, and warns in the release PR that no test
   error was sent.
6. Build PRs can't change what Verify's evidence rests on: `mobile-preview.yml`, the script that reads its
   results, and the app's file that reports its commit and errors. Flow files count as tests, so a removed flow or
   assertion is a finding, as for any test.
7. A web product's Verify is unchanged.

### R3 Releasing to testers

1. Merging the release PR builds the merge commit at Expo for each chosen store and submits it to TestFlight or
   Google Play's internal track. Only when every submission has finished successfully at Expo does it tag `v<version>` and publish
   the GitHub Release. That means the stores took the upload. Apple can still reject or hold a build while it processes it, so the
   release says to check that testers see it.
2. Nothing goes to the public. The track is written by `release.yml` itself, which Claude can't edit, and not read from a
   file that Build could change. No step submits for public review. The owner does that in each store.
3. If a build or a submission fails, there is no tag and no release. An issue labelled `bug` says which store
   got the build and which didn't, and links the builds. Running the workflow again is safe: it uses what an earlier try built and sent, and only what failed gets a new build, with a higher number.
   If Google refuses an app's first release because it wants a manual upload, the issue says so, with the build to upload and where.
4. There is no automatic rollback, since a store can't take a build back. Testers keep the earlier
   build, and the issue and the release PR say how to stop a bad one. The release PR never claims a rollback.
5. Before any build, the run checks its settings, and that the `production` environment, which holds Expo's token, allows
   only `main`. What's missing or wrong fails it, each with the step that fixes it.
6. A release waits at Expo for as long as its queue takes, up to 5.5 hours. `release-watch.mjs` waits up to 110 minutes at a time, then says
   it's still running, and Verify starts it again, or `/factory:resume` picks it up.
7. The release PR says that merging sends builds to testers and what each store still needs from the owner. In an adopted
   repo it lists every existing file the release changes, since merging also publishes those to whatever site `main` serves.
8. The app's own settings answer Apple's export-compliance question, so a build isn't held for it.

### R4 The guard covers mobile

1. Claude can't submit to a store by another tool: `npx testflight`, `eas workflow:run`, and `fastlane`'s
   upload and release commands are blocked like `eas submit` is. A command that mentions them and can't be followed is
   blocked too.
2. Two more kinds of file count as secrets: `*.mobileprovision`, and Google keys named `*service-account*.json` or
   `*service_account*.json`. (`.p8`, `.jks`, `.keystore` and `credentials.json` already do.) A mobile product's `.gitignore` has them all.
3. Every existing guard case keeps its verdict.
4. Build PRs can't change `.factory/product.json` or `eas.json`.

### R5 Adding the factory to an existing repo

1. `/factory:start "<idea>"` in a git repo that isn't a product asks one question: convert this repo, or, on
   the owner's computer only, make a new one. Then it interviews as today, with the existing code read
   first, so that "this" in the request means it.
2. `adopt-repo.mjs` adds the factory's files on `factory/adopt`. **No existing file is moved, deleted or
   overwritten**, with these exceptions, which are merged and listed: `package.json`, `.gitignore`,
   `.gitattributes`, `.prettierignore`. An existing `README.md` and `LICENSE` stay as they are. A script of the same name is
   kept as `original:<name>`. One that is a bare `node --test` is limited to the existing tests, or it would pick up the factory's.
3. It refuses, before it changes anything, and names each reason with what to do, when:
   - the tree has uncommitted work, other than the intent file it was given;
   - the repo has no commit yet, or its default branch isn't `main`;
   - `develop` exists, or a `factory/adopt` that this script didn't make or whose PR is closed;
   - it has `apps/` or `packages/`, or any other file would collide;
   - its `package.json` isn't `"type": "module"` and it has `.js` files that would load differently;
   - it has another package manager's lockfile, or a workflow that runs a script that would be renamed.
4. The factory's checks skip existing code, which the product's settings list: whole folders only where the factory adds nothing,
   and file by file elsewhere. Existing tests aren't run by `ci`; the PR says so.
5. It opens one PR into `main`. The PR says what was added and merged, which scripts were renamed and that a host outside GitHub that runs
   them must be told, which live site or workflows the repo has, and that changes to `main` then need a PR with a green `ci`.
   `spec/INTENT.md` is in it, so that a new session needs nothing from the old one. **The owner merges it.** Claude never does.
6. After the merge, a new session with `/factory:start --continue` makes `develop` from `main`, creates the
   labels and the ledger, and goes on from step 4. It compares the merge commit with the commit before it, to check that existing files
   were kept, and says if GitHub Pages failed to build it.
7. In every state between those steps, `/factory:start`, `--continue`, `/factory:resume` and `/factory:status` say or do the right next thing
   (the table in interfaces.md). The interview is never held twice.
8. A repo with only a README can be adopted too. That is how a new product starts from the cloud.
9. A later change to an existing file alone doesn't start a release. Removing existing code is the owner's own PR: the planner
   leaves it out, because Build may not delete tests.
10. When GitHub Pages builds the repo with Jekyll, the factory's own files are kept out of the site.

### R6 Starting in a cloud session

1. In the cloud, step 0 uses `/factory:doctor`'s checks and goes on if they pass. On a computer nothing
   changes.
2. `new-repo.mjs` still needs a computer. In the cloud, Define says so and says how to go on: make a repo on
   GitHub with "Add a README" ticked, start a session on it, and run the same command.
3. Every setup step for a mobile product says how to do it in a browser, or that it needs a computer's terminal once. Only iOS signing is
   known to need that. The interview says so before the owner chooses iOS.
4. The protection can be set on GitHub's website: two ruleset files to import, then the `production` environment limited to `main`, then secret scanning
   with push protection, each as its own step. `/factory:build` checks the
   result as it does today, and still refuses an unprotected repo. The environment can't be read from the cloud, so R3.5 checks it.
5. In the cloud, Define lists the steps it couldn't check in the spec PR, as today.

### R7 Shipping

1. The version is 0.12.0 and the guard's is raised. The README covers mobile products, existing repos and
   the accounts they need.
2. No text still says that the factory makes only web products, or that a product can't start in the cloud.

## Tech stack

Plain Node.js 22 or later with `node:test`, no runtime dependencies. The mobile template: Expo SDK 58,
React Native 0.88, Expo Router, `jest-expo`, `@sentry/react-native`, and Maestro for flows. Exact versions
are pinned to what Expo's own `expo install --check` accepts.

## Commands

    npm ci
    npm test
    npm run lint
    npm run typecheck
    npm run workflows          copies shared code into the workflow scripts
    claude plugin validate plugins/factory

## Testing strategy

- Each requirement gets a test that fails on today's code and passes after the change.
- `adopt-repo.mjs` is tested on real git repos made in a temporary folder, one shaped like
  `pocket-music-player`: flat files, its own `package.json` and tests, no `develop`.
- This repo's CI renders a mobile product, installs it, runs its `factory:check`, and runs the preview job
  itself on an emulator and a simulator. That proves R1 and R2.1 without any other repo.
- The release workflow runs in tests with a stand-in for `eas`, through every outcome in R3.
- Existing tests change only where a requirement changes what they assert, and the commit says which.

## Boundaries

- **Always:** keep existing files as they are; fail closed when a run or a commit can't be read.
- **Ask first:** any change to the guard. **R4 is one, and only adds refusals. Merging this spec PR approves it.**
- **Never:** merge into `main`, submit to a store outside `release.yml`, put a key or token where Claude can
  read it.

## Success criteria

1. A fresh mobile render passes `factory:check`, and its preview job passes on both platforms, in this
   repo's CI.
2. A flow that fails, an app that crashes at start, and a run for an older commit each make
   `preview-mobile.mjs` answer "not ready", in tests.
3. In a local copy of `pocket-music-player`, adopting changes no existing file but the merged four, all its own tests pass through
   `original:test`, and `factory:check` passes. Nothing is pushed to the real repo.
4. Each refusal in R5.3 leaves the repo exactly as it was.
5. In each state of the adoption table, a new session with nothing but GitHub gives the right next step, in tests.
6. With one store refusing, there is no tag and no release, and the issue names the store.
7. A web product renders byte for byte as before, except: `.gitignore` (the committed settings and protection files), the two
   protection files, `labels.json` (`area:mobile`) and `eslint.config.mjs` (it skips existing code).
8. `npm test`, lint, typecheck, `claude plugin validate` and the skill evals pass, on Linux and Windows
   where they run today.

**Not proved before release:** a real Expo build and a real store submission. They need the owner's Expo,
Apple and Google accounts, and nothing in this repo may hold their keys. Also not proved: a whole Define in a new
cloud session, since account plugins come from `main`. The first mobile product tries both.

## How the pipeline applies to this repo

As in cycles 1 and 2: this repo has no ledger, `develop` or staging. Work happens on
`claude/peaceful-franklin-d7nv2t`, one commit per issue, each reviewed before the next. `npm test`, lint and
typecheck stand in for `factory:check`, and CI plus the criteria above for Verify. One PR into `main` is
Gate 2.

## Out of scope (deferred)

- **Public store release**, store listings and screenshots.
- **Updates without a store build** (EAS Update).
- **A web or API app beside a mobile one**, and adding a platform to a live product.
- **Desktop.**
- **Operate's hotfixes for mobile** beyond what works unchanged: its draft PR into `main` ships to testers.
- **Moving or removing existing code.** That is for the product's own plan.
- **Repos whose default branch isn't `main`.**

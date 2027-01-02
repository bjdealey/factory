---
name: ship-mobile
description: The ship contract for mobile (Expo) products - whether GitHub has built the app from a commit and run its flows (preview), how a merged release reaches testers on TestFlight and Google Play, and how to stop a bad build. Use when Verify or Operate needs the preview run for a SHA, when a mobile release failed, or when the user asks how a mobile release, its testers, EXPO_TOKEN or a bad build works.
allowed-tools: Bash(node:*), Bash(git fetch:*), Bash(git rev-parse:*)
---

# Ship mobile (Expo)

The contract is `${CLAUDE_PLUGIN_ROOT}/ship/mobile/contract.json`. Verify and Operate use only its four
steps. There is no staging: GitHub builds the app from `develop` and runs it on an emulator and a
simulator. Testers get a build only through `release.yml`, and the public only from the user, in each store.

| Step       | Who runs it                                      | What it does                                                  |
| ---------- | ------------------------------------------------ | ------------------------------------------------------------- |
| `preview`  | GitHub (`mobile-preview.yml`); you read it        | builds the app from `develop` and runs its flows              |
| `release`  | GitHub (`release.yml`), when the user merges      | builds with Expo and sends the builds to testers              |
| `smoke`    | the preview run                                  | a store's build can't be opened from CI, so nothing runs later |
| `rollback` | nobody: there is none                            | a store can't take a build back                               |

## preview: did the app run, built from this commit?

From the product repo:

```bash
git fetch origin +refs/heads/develop:refs/remotes/origin/develop
node "${CLAUDE_PLUGIN_ROOT}/scripts/preview-mobile.mjs" --sha "$(git rev-parse origin/develop)"
```

Run it as a background command with the longest time limit: it waits up to 90 minutes for the run of
`mobile-preview.yml`, then prints `{"kind":"run","url":…,"sha":…,"ready":true|false,"detail":…,"flows":[…]}`.

- Exit 0: ready. Every store in the settings has at least one flow, and all of them passed.
- Exit 1: not ready. `detail` says what failed or that time ran out. The run at `url`, if there is one, has the log and any screenshots.
- Exit 4: GitHub couldn't be read.

A push to `develop` starts the run. Never start a build at Expo yourself.

## release: to testers, through GitHub Actions only

`release.yml` runs when the user merges the release PR into `main` (Gate 2), or a hotfix PR. **Merging
sends builds to testers.** The job `release-mobile`, in the environment `production`:

1. checks the settings, the token and that it's the right app, before any build;
2. has Expo build the merge commit for each store, and waits until all of them are built;
3. sends them to TestFlight and to Google Play's internal track, never to a public one.

When every store has taken its build, the job `publish` makes the tag `v<version>` and the GitHub Release. It takes
from half an hour to a few hours, most of it waiting for Expo.

- "Released" means that the stores took the upload. **Apple can still hold or refuse a build**: it processes each one,
  and people outside the App Store Connect team get it only after Apple's beta review. The user checks
  that testers see it.
- Never run `eas build`, `eas submit`, `eas update` or any other command that changes something at Expo or in a
  store, and never re-run `release.yml`. The guard blocks sending to a store, production updates and
  `release.yml`. It doesn't block the rest, such as `eas build` or `eas credentials`: this rule does.
- The version is `package.json`'s. `release.yml` refuses one that's already released, so Verify's
  `chore/version-<x>` PR must raise it, and so must a hotfix PR (patch). Expo counts the build numbers.
- It writes the store settings itself. What `apps/mobile/eas.json` says is only for the user's own use of the EAS CLI.
- Merges that touch only `spec/`, `docs/`, `tasks/`, `CONSTRAINTS.md` or `.factory/product.json` release nothing.

## When a release fails

It publishes nothing and opens one issue for the version (label `bug`, with the `factory:release-rollback`
marker), which says what each store has and what to do. Nothing was undone, so don't say that it was. A version
that is already released, or older than the latest, stops earlier and opens no issue: the run says why.

- The cause is a setting at GitHub, Expo or a store, or one of them was down: once that's right, **the user** opens
  the run and chooses "Re-run failed jobs". Any number of times is safe: it sends nothing twice, uses a build that
  wasn't sent yet, and builds anew only what failed. `/factory:resume` then watches it.
- The cause is in the repo's files, `.factory/product.json` included: it needs a new version, since a run keeps
  the files of its own commit.
- Google takes an app's very first release only by hand. The issue says which file to upload, and where.

## Stopping a bad build

Only the user can, in the store:

- **TestFlight:** in App Store Connect, open TestFlight, then the build, and choose Expire Build.
- **Google Play:** in the Play Console, open Testing, Internal testing, and choose Pause track.

Don't count on either to take the build off phones that have it. The way back is a newer version with the fix, which Operate or the next cycle brings.

## Setting it up

The steps are a checklist, for the stores the product has. In a cloud session it checks none, and says how to do
each in a browser:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/setup-check.mjs" --product <owner/name> --platforms mobile --stores <ios,android>
```

Only signing for iOS needs a computer's terminal, once. Keys and tokens are the user's to enter, never yours.

Define does them before the spec PR is marked ready, and records them with `--record <cycle>`. Only what waits for Apple or Google can come later,
and the spec PR lists it. All of it must be done before the release.

### A value that comes after Gate 1

The app's number at Apple (`mobile.ascApp`) can come this late, when Apple took long. Build may not change `.factory/product.json`, so it takes one PR that the user merges:

1. On a branch `chore/apple-app` from `origin/develop`, put the value in that field, change nothing else, commit and push.
2. Make the label, which the repo may lack. It's safe to run again:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/gh.mjs" label create factory:owner-merge --color D93F0B --description "Changes a protected file, so only the owner merges it" --force
   ```

3. Open the PR:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/gh.mjs" pr create --base develop --head chore/apple-app --title "chore: add the app's number at Apple" --label factory:owner-merge --body-file <body file>
   ```

4. Give the user its link, with one sentence on why it's theirs. **They** merge it, never you. Everything else goes on meanwhile.

## What is where

- `.factory/product.json`, under `mobile`: the identifier, the stores, `expoProject` and `ascApp`. None is secret.
- The `production` environment on GitHub holds `EXPO_TOKEN`, and only `main` may use it.
- Expo holds everything else that's secret: Apple's and Google's keys, and Sentry's upload token. They never pass
  through GitHub, or through you: the user enters each one.

---
name: ship-extension
description: The ship contract for browser extension products - whether the extension built from a commit is sound and starts in Chromium (preview), how a merged release becomes a zip on GitHub Releases, and how people install it, update it and go back to an earlier version. Use when Verify needs the preview of a SHA, when an extension's release failed, or when the user asks how an extension is released, installed, updated or taken back.
allowed-tools: Bash(node:*), Bash(git fetch:*), Bash(git rev-parse:*)
---

# Ship an extension

The contract is `${CLAUDE_PLUGIN_ROOT}/ship/extension/contract.json`. Verify and Operate use only its four
steps. Nothing is deployed: a release is a zip on the repo's Releases page, which each person installs by hand.

| Step | Who runs it | What it does |
| --- | --- | --- |
| `preview` | you, on this machine | builds a commit in a folder of its own, checks the package and starts it in Chromium |
| `release` | GitHub (`release.yml`), when the user merges | builds, zips, tries what's in the zip, and publishes it |
| `smoke` | the release job, before it publishes | the `@smoke` flows, on the unpacked zip. The preview is what you can run yourself |
| `rollback` | nobody: there is none | every earlier version stays on the Releases page |

## preview: is the extension built from this commit ready to check?

From the product repo:

```bash
git fetch origin +refs/heads/develop:refs/remotes/origin/develop
node "${CLAUDE_PLUGIN_ROOT}/scripts/preview-extension.mjs" --sha "$(git rev-parse origin/develop)"
```

It takes a few minutes the first time. It prints
`{"kind":"folder","url":"","path":…,"dist":…,"sha":…,"ready":true|false,"detail":…}`.

- Exit 0: ready. `path` is the commit's own folder, under `.factory/preview/`, and `dist` the built extension in it. The checkout isn't touched.
- Exit 1: not ready. `detail` says why: the install, the build, the package check or the start in Chromium.
- Exit 2: bad usage, or not a commit of this repo: fetch it first.

It removes the previews of other commits, except with `--keep` and those that git has locked.

## release: a zip on GitHub, through GitHub Actions only

`release.yml` runs when the user merges the release PR into `main` (Gate 2), or a hotfix PR. **Merging
publishes the version.** The job `release-extension`, in the environment `production`, needs no secret. It:

1. builds the merge commit, zips it and unpacks that zip;
2. runs the package check and the `@smoke` flows on what was unpacked;
3. uploads the zip and its SHA-256 checksum to a draft, and compares them with what was tried;
4. publishes the draft, which makes the tag `v<version>`.

- Never re-run `release.yml`, or make or change a tag or a release. The guard blocks the first.
- The version is `package.json`'s. A version that is already released can't be released again, so Verify's `chore/version-<x>` PR must
  raise it, and so must a hotfix PR (patch).
- Merges that touch only `spec/`, `docs/`, `tasks/`, `CONSTRAINTS.md` or `.factory/product.json` release nothing.
- Starting it by hand is refused, with a link to the release: there is nothing to deploy again.

## Installing, updating and going back

The notes of each release say the first two. **No browser updates by itself**: whoever uses it does this for each version.

- **Install:** download `<name>-v<version>.zip` from the Releases page and unpack it where it can stay. Open `chrome://extensions` (in Edge,
  `edge://extensions`), turn on Developer mode, choose "Load unpacked" and pick the folder `<name>`.
- **Update:** delete that folder, put the new version's in the same place, and choose Reload on the extension. What was saved in it stays, since its
  ID doesn't change.
- **Go back:** the same, with an earlier version's zip. Verify checks that the version before can read what this one saved, but not versions before that.
- **Remove:** removing it in the browser also deletes what was saved in it.

A new version that reaches more sites or asks for another permission lists them in its notes.

## What isn't tested

- **The live site.** The flows open sample pages, and a site can change without telling anyone. Before merging a release PR, the user tries `develop`'s
  build on the site: the PR says how.
- **Edge**, and any other browser: the flows run in Chromium.

## When a release fails

Nothing was published and nobody's version changed, so don't say that anything was taken back. It opens one issue (label `bug`, with the
`factory:release-rollback` marker) that names the step.

- GitHub was down, or a download failed: **the user** opens the run and chooses "Re-run failed jobs". That is safe any number of times, and publishes one
  release. `/factory:resume` then watches it.
- The cause is in the repo's files: it needs a fix in a PR into `main`, since a run keeps the files of its own commit. Its version can stay the same, as
  long as that version isn't on the Releases page.

## Stopping a bad version

Only the user can. On the Releases page they edit the bad version's notes to say so, or delete it, and people go back by hand. Nobody is told by
their browser. A hotfix is a new version, which everyone installs by hand too.

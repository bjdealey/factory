---
name: ship-web
description: The ship contract for web products on Railway - whether staging is running a commit yet (preview), smoke checks against staging, and what release and rollback do and who runs them. Use when Verify or Operate needs staging's URL or readiness for a SHA, when checking a web deploy, or when the user asks how a web release, a rollback or the Railway and Sentry setup works.
allowed-tools: Bash(node:*), Bash(git fetch:*), Bash(git rev-parse:*)
---

# Ship web (Railway)

The contract is `${CLAUDE_PLUGIN_ROOT}/ship/web/contract.json`. Verify and Operate use only its
four steps. Staging runs `develop` and deploys itself; production changes only through
`release.yml`.

## preview: is staging running this commit?

From the product repo:

```bash
git fetch origin +refs/heads/develop:refs/remotes/origin/develop
node "${CLAUDE_PLUGIN_ROOT}/scripts/preview-web.mjs" --sha "$(git rev-parse origin/develop)"
```

It finds staging (`$STAGING_URL`, else the repo's variable) and polls staging's `/healthz` for up to 15 minutes,
then prints `{"kind":"url","url":…,"sha":…,"ready":true|false,"detail":…}`. In a cloud session, which
can't read the variable, it uses the newest successful staging deployment on GitHub.

- Exit 0: ready. Use `url` for the E2E run and the smoke check.
- Exit 1: not ready in time. Report `detail`; staging's deploy probably failed or is still
  building, so ask the user to look at the staging deploy logs in Railway. With `"problem":"network"`,
  ask them to allow that address in the cloud environment's settings instead.
- Exit 3: no staging address. In a cloud session, ask the user to set `STAGING_URL` in the cloud
  environment's settings and start a new session. Otherwise run the product checklist below.
- Exit 4: GitHub couldn't be read.

Never deploy staging yourself; a push to `develop` does it.

## smoke: does staging work?

Once preview is ready, from the product repo:

```bash
node scripts/smoke-web.mjs <url> <sha>
```

It checks `/healthz` reports the SHA, `/` serves the app's title, and the Playwright `@smoke`
specs pass, then prints `{"ok":…,"checks":[…]}`. Exit 0 passed, 1 failed, 2 bad arguments. The
first run on a machine needs `pnpm exec playwright install chromium`.

## release: production, through GitHub Actions only

`release.yml` (job `release-web`, environment `production`) runs when the user merges the
release PR into `main` (Gate 2), or a hotfix PR. It builds, uploads source maps to Sentry,
deploys with `railway up` using the production-only token, smoke-tests `PRODUCTION_URL`, then
tags `v<version>`, publishes the GitHub Release (notes are the merged PR's body) and records
the deploy in Sentry.

- Never run a Railway write against production (`railway up`, `redeploy`, `variables`,
  `config apply` and so on), `gh workflow run release.yml`, or anything that sets production
  secrets. The guard blocks these; don't look for another way.
- The app service's settings (build, start, health check, pre-deploy, and staging's GitHub
  source) live in `.railway/railway.ts`, not `railway.json`, which Railway no longer reads for
  `railway up`. Railway doesn't read the file during deploys either: `railway config apply` writes
  it to an environment, in setup. If you change it, apply it to staging yourself
  (`railway config apply --environment staging --yes`) and tell the user to apply it to
  production before the next release. `railway config plan --environment <name>
  --detailed-exit-code` exits 0 when Railway matches the file, 2 when it doesn't.
- The version is `package.json`'s. `release.yml` refuses a version that's already released, so
  Verify's `chore/version-<x>` PR must bump it, and so must a hotfix PR (patch).
- Merges that touch only `spec/`, `docs/`, `tasks/` or `CONSTRAINTS.md` don't deploy.

## rollback

- Automatic: when the production smoke check fails, `release.yml` redeploys the previous tag,
  checks it, and opens an issue titled "Rolled back v<x> → v<prev>" (label `bug`, with a
  `factory:release-rollback` marker). The run then fails. Operate triages that issue from the
  release diff and may open a draft hotfix PR into `main`.
- By hand, it's the user's: tell them to run
  `gh workflow run release.yml -f ref=v<prev>` in their own terminal. Never run it yourself.

## Migrations

Railway runs `pnpm db:migrate` before each deploy, and skips the deploy if it fails. Migrations
must be expand/contract (`agent-skills:deprecation-and-migration`), so the previous release
still works against the new schema and a rollback is always safe.

## Setup for a product

The Railway, GitHub-connection, token and Sentry steps are in the product checklist:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/setup-check.mjs" --product <owner/name> --platforms web
```

Define does all that a release needs before the spec PR is marked ready, and records it with `--record <cycle>`. The command above shows how things are now.

Run the `claude` steps yourself (the Railway staging commands, and the PR that adds the Sentry
DSN, which isn't secret). Show the `you` steps to the user: tokens and secrets never pass
through you, so the user runs every `gh secret set` in their own terminal.

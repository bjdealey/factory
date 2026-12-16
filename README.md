# factory

A Claude Code plugin that takes a web product from an idea to production, and keeps it supported afterwards, with only two human decisions:

1. **Gate 1:** you merge the spec PR. That approves the spec, the plan and the tickets together.
2. **Gate 2:** you merge the release PR. That ships to production.

Everything between those gates runs on Claude Code's own features: saved workflows, subagents, hooks and cloud scheduled tasks. It calls the [agent-skills](https://github.com/addyosmani/agent-skills) collection by name, and GitHub, Railway and Sentry do the hosting, CI and monitoring. The plugin is a thin layer of orchestration and guardrails on top.

> **Status: pre-alpha.** Milestone 1 (web products on Railway) is being built. So far there are `/factory:status`, `/factory:doctor` and `/factory:resume`, a short summary at the start of each session in a factory product, and the guard and quality-gate hooks (installed into product repos once `bootstrap` exists). The stage commands aren't built yet.

## Install

```text
/plugin marketplace add bjdealey/factory
/plugin install factory@factory
/plugin marketplace add addyosmani/agent-skills
/plugin install agent-skills@addy-agent-skills
```

## How the gates are enforced

Claude Code can act under your own GitHub identity, so a prompt that says "don't merge to main" isn't enough. Each product repo the factory creates carries:

- a **PreToolUse guard hook** that blocks, before they run, merges into `main`, pushes to `main`, production deploys, protection changes and reads of secret files;
- a **quality-gate hook** that won't let Claude finish while typecheck, lint or tests fail;
- **GitHub rulesets with no bypass**, as a backstop.

The hooks live in [`plugins/factory/guard/`](plugins/factory/guard/) and are copied into each product repo as `.factory/hooks/`, registered by the repo's own `.claude/settings.json` (template in [`plugins/factory/templates/common/`](plugins/factory/templates/common/.claude/settings.json)). They run as project hooks, so they also apply in cloud sessions and inside workflow agents, and Claude can't edit them. The guard reads Bash, PowerShell and cmd syntax, sees through wrappers such as `bash -c`, `pwsh -EncodedCommand`, `npx` and `env`, and blocks anything it can't follow when it mentions a guarded tool. [`tests/guard/cases.json`](tests/guard/cases.json) lists what it allows and blocks.

## Repository layout

```text
.claude-plugin/marketplace.json   the marketplace (lists ./plugins/factory)
plugins/factory/                  the plugin itself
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

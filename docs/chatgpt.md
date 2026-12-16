# Factory in ChatGPT

The `chatgpt` branch packages the factory plugin for ChatGPT (Work mode and the desktop app's Plugins Directory) and Codex. `main` stays the Claude Code version. The plugin code is the same. This branch adds two manifests that ChatGPT reads before the Claude ones:

| File | Read by | What it does |
| --- | --- | --- |
| `.agents/plugins/marketplace.json` | ChatGPT, Codex | The marketplace: one plugin, `factory`, from `./plugins/factory`. |
| `plugins/factory/.codex-plugin/plugin.json` | ChatGPT, Codex | The plugin manifest, with `"skills": ["./skills/", "./skills/vendor/"]`. |
| `.claude-plugin/marketplace.json`, `plugins/factory/.claude-plugin/plugin.json` | Claude Code | Unchanged from `main`. |

**Why a second plugin manifest.** When a manifest lists `skills`, ChatGPT scans only those paths and skips the default `./skills/`. The Claude manifest lists only `./skills/vendor/`, because Claude Code adds the listed paths to `./skills/`. Read by ChatGPT, it exposes the 2 vendored skills and none of the 9 factory skills. The ChatGPT manifest lists both folders. ChatGPT searches `./skills/` recursively and loads each `SKILL.md` once, so the result is 11 skills with no duplicates. `tests/repo/manifests.test.mjs` keeps the two manifests' name, version and description the same.

## Install

**A workspace admin**, from GitHub: Workspace settings › Plugins › Add › Import marketplace.

- Source: `https://github.com/bjdealey/factory` (the repository URL only)
- Path: leave empty (the marketplace is at the repository root)
- Branch, tag, or commit: `chatgpt`

**Just you**, with the Codex CLI on the computer where the ChatGPT desktop app runs:

```bash
codex plugin marketplace add bjdealey/factory --ref chatgpt
```

```bash
codex plugin add factory@factory
```

Then restart the ChatGPT desktop app, open the Plugins Directory and choose the **factory** marketplace. OpenAI documents the Plugins Directory as listing each configured marketplace. Whether the desktop app picks up a marketplace added by the CLI hasn't been checked here.

## Check it loaded

The plugin should list 11 skills, each named `factory:<skill>`:

`factory:build`, `factory:doctor`, `factory:resume`, `factory:setup`, `factory:ship-web`, `factory:start`, `factory:status`, `factory:triage`, `factory:verify`, `factory:verification-before-completion`, `factory:webapp-testing`.

In Codex, `/skills` lists them, and `$` followed by a skill's name invokes it. If you see only `verification-before-completion` and `webapp-testing`, ChatGPT is reading the `main` branch.

## What carries over, and what doesn't

The skills load, but the factory pipeline is built on Claude Code features that ChatGPT doesn't have:

| What the skills use | In ChatGPT |
| --- | --- |
| `${CLAUDE_PLUGIN_ROOT}` in skill commands (`node "${CLAUDE_PLUGIN_ROOT}/bin/…"`) | Not set for skill commands, only for plugin hooks. Every factory skill except the two vendored ones runs its scripts this way. |
| The **Workflow** tool, with `factory:build-workflow` and `factory:verify-workflow` (`workflows/*.js`) | No equivalent. `build` and `verify` can't launch their runs. |
| The **Agent** tool with the plugin's subagents (`agents/*.md`: planner, doubter, implementer, reviewer, fixer, tester, release-lead) | ChatGPT doesn't load a plugin's `agents/`. `start` (doubter, planner) and the workflows depend on them. |
| The **Skill** tool, calling `agent-skills:*` from the `agent-skills@addy-agent-skills` Claude plugin | Only works if that plugin is also installed in ChatGPT. Used by `start`, `build`, `verify`, `resume`. |
| The guard and quality-gate hooks, which a product repo registers in `.claude/settings.json` | ChatGPT loads project hooks from `.codex/`, not `.claude/`. The guard doesn't protect a ChatGPT session; the product's GitHub rulesets still do. `start`, `build`, `verify` and `triage` refuse to run unguarded. |
| The plugin's `SessionStart` hook (`hooks/hooks.json`) | OpenAI's docs say plugin lifecycle hooks run only for plugins installed by hand in the Codex desktop app. |
| `$ARGUMENTS`, `allowed-tools`, `argument-hint`, `/factory:<cmd>` | Not substituted or used. ChatGPT reads only `name` and `description` from the frontmatter. |
| Background shell commands that wake the session (gate waits in `start`, `verify`) and cloud scheduled tasks (Operate) | Claude Code features with no direct equivalent here. |
| `setup` and `doctor` checks for the Claude CLI, Claude plugins and the Claude GitHub App | They describe a Claude Code machine, so they report ❌ for those even when ChatGPT is fine. |

`verification-before-completion` and `webapp-testing` have no Claude-specific dependencies. `webapp-testing` needs Python and Playwright wherever ChatGPT runs its commands.

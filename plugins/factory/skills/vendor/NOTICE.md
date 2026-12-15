# Third-party skills bundled with the factory plugin

The factory plugin is MIT licensed (see `LICENSE` at the repository root). The skills in this
folder were written by others and keep their own licences. Each folder holds the upstream
licence and a `SOURCE.md` with the exact upstream commit and file hashes. None of the files has
been modified.

| Skill | Called as | Upstream | Licence | Copyright |
|---|---|---|---|---|
| `verification-before-completion` | `factory:verification-before-completion` | [obra/superpowers @ 522986d](https://github.com/obra/superpowers/tree/522986dabe61efd8bee711a6ffe30df679cf6195/skills/verification-before-completion) | MIT | © 2025 Jesse Vincent |
| `webapp-testing` | `factory:webapp-testing` | [anthropics/skills @ c82f95b](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/webapp-testing) | Apache-2.0 | © 2026 Anthropic, PBC |

The 26 agent-skills skills the factory calls (`agent-skills:<name>`) are **not** bundled: they
come from the `agent-skills@addy-agent-skills` plugin, which you install alongside this one.

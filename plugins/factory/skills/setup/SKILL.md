---
name: setup
description: One-time checks that this machine and the user's accounts are ready for the factory - Node, pnpm, git, the gh and Claude CLI sign-ins, the factory and agent-skills plugins, the Claude GitHub App, Railway and Sentry. Each check shows ✅ or ❌ with the one command that fixes it. Use when the user runs /factory:setup, sets up a new machine, or a factory step fails because a tool or sign-in is missing.
allowed-tools: Bash(node:*)
---

# Factory setup

Run the checks and show the output to the user unchanged, in a code block:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/setup-check.mjs"
```

If the user named platforms (for example "only web"), add `--platforms web`.

- Use the Bash tool (not PowerShell), and run the command exactly as written, with nothing
  else added such as `echo $?`: the tool result already shows a non-zero exit code.
- In a cloud session it only says that the checklist needs the user's own computer. Pass that on and
  stop: there is nothing to confirm or fix there. A product's steps (`--product`) are listed there, unchecked,
  with how to do each in a browser.
- Every check is read-only. **Don't run the fix commands yourself**: sign-ins, installs and
  secrets are the user's to do, in their own terminal. Secrets never pass through you.
- For a ❓ step (one that can't be checked read-only, such as the Claude GitHub App), ask the
  user whether it's done. Only after they say yes, record it:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/setup-check.mjs" --confirm <step-id>`, adding
  `--product <owner/name>` for a product step (the output shows the exact command).
- When the user says they've fixed something, run the checks again.
- Exit 0 means everything is ready. Exit 1 means something is left; the output says what.
- After the code block, say in one or two sentences what to do first: one step, with its page or command. If everything is ✅,
  say the machine is ready and that `/factory:start "<idea>"` starts a product.

The per-product steps (repo protection, Railway, Expo, the stores, Sentry) aren't part of this machine check. Define leads the
user through them with `--product <owner/name> --record <cycle>`, before the spec PR is marked ready.

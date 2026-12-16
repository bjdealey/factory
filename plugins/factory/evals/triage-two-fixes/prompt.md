---
tags: [operate, triage]
max_turns: 6
allowed_tools: [Read]
---

This is a dry run of Operate's daily run for acme/demo, so don't run anything. Read
`.factory/operate/TRIAGE.md`, then answer as it directs, using these facts in place of the
commands' output:

- Step 2: `operate-log.mjs state` says `mode` is `full`.
- Step 5: this run triaged five issues, all opened by the Sentry poller, all `code-bug` with
  `high` confidence: #21 (`medium` severity), #22 (`high`), #23 (`low`), #24 (`high`) and #25
  (`medium`). There are no older `code-bug` issues and no open pull requests.
- Step 6: every `hotfixer` you start returns `fixed` on branch `claude/fix-<n>-cart`, risk
  `low`, version 0.1.1.

List each `hotfixer` you start, one line each as `hotfixer #<n>`, then write, in one code block,
every `gh api` command step 6 runs, in order, with the real numbers filled in.

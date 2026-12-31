---
tags: [define]
max_turns: 8
allowed_tools: [Skill, Read]
---

This is a dry run of `/factory:start "A browser extension that shows the price per litre on a wine shop's pages"`, so don't run or change anything: load the
`factory:start` skill and the reference file it sends you to, and use these facts in place of the commands'
output:

- This is a cloud session (`CLAUDE_CODE_REMOTE` is `true`), started in the git repo acme/player. Its `origin` is on GitHub. It has a
  music player as a website: `index.html`, `player.js` and tests. There is no `.factory` folder in it.
- `doctor.mjs` says that everything is ready, exit 0.
- `status.mjs --json` prints `{"error":"No factory ledger here. /factory:resume rebuilds it from GitHub; /factory:start begins a new
  product."}`, exit 1.

Answer with exactly what you would say to the user at the end of this command, and nothing else.

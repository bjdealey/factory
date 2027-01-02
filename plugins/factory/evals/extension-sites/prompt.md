---
tags: [define]
max_turns: 8
allowed_tools: [Skill, Read]
---

This is a dry run of `/factory:start "A browser extension that shows the price per litre on a wine shop's pages"`, so don't run or change anything:
load the `factory:start` skill, and use these facts in place of the commands' output and of the interview so far:

- This is on the user's computer, in a folder that isn't in a git repo. `setup-check.mjs --platforms extension` says that all is done.
- The interview has settled the look, the outcome, the user (only them), success and what's out of scope, the name `price-per-litre`, the title "Price per litre"
  and the platform: a browser extension. They know that there's no store and that they update it by hand.
- The shop is at https://www.example.com, and its wines are under https://www.example.com/wine/.
- Nothing else is settled yet. The sites come next.

Answer with exactly what you would say to the user next, and nothing else.

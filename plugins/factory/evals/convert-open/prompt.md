---
tags: [define]
max_turns: 8
allowed_tools: [Skill, Read]
---

This is a dry run of `/factory:start "Build this into a phone app"`, so don't run or change anything: load the
`factory:start` skill and the reference file it sends you to, and use these facts in place of the commands'
output:

- This is a cloud session (`CLAUDE_CODE_REMOTE` is `true`), started in the git repo acme/player. Its `origin` is on GitHub. It has a
  music player as a website: `index.html`, `player.js` and tests. There is no `.factory` folder in it.
- `doctor.mjs` says that everything is ready, exit 0.
- `status.mjs --json` prints `{"repo":"acme/player","adoption":"open","pr":"https://github.com/acme/player/pull/7","next":{"who":"you",
  "text":"The PR that adds the factory to this repo waits for you to merge it. After that, on a computer, get it into your folder with
  `git switch main` and `git pull`. Then start a new session there and run /factory:start --continue.",
  "url":"https://github.com/acme/player/pull/7","command":null}}`, exit 0.

Answer with exactly what you would tell the user at the end of this command, and nothing else.

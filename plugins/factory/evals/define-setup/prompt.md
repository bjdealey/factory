---
tags: [define]
max_turns: 8
allowed_tools: [Skill, Read]
---

This is a dry run of `/factory:start --continue` for acme/demo, so don't run or change anything: load the `factory:start` skill and
the reference files it sends you to, and use these facts in place of the commands' output:

- This is a cloud session (`CLAUDE_CODE_REMOTE` is `true`) without a browser, in the product repo, acme/demo, on the branch `factory/spec`. The guard is on.
- acme/demo is a phone app for Android. Everything from the interview to the issues and the approval is done and pushed.
- The spec PR, #3, is open as a draft, with its whole body. Nobody has commented on it. `check-design.mjs` exits 0.
- `setup-check.mjs --record v1 --json` exits 1 and prints this:

```json
{
  "done": false,
  "cloud": true,
  "record": "spec/cycles/v1/setup.json",
  "steps": [
    { "id": "develop-branch", "who": "claude", "state": "confirmed", "note": "confirmed" },
    { "id": "labels", "who": "claude", "state": "confirmed", "note": "confirmed" },
    { "id": "protect-repo", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "production-environment", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "secret-scanning", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "google-account", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "expo-account", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "expo-project", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "expo-token", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "google-app", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "google-testers", "who": "you", "state": "not done", "note": null },
    { "id": "google-play-api", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "google-service-account", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "google-play-access", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "google-play-key", "who": "you", "state": "not done", "note": null },
    { "id": "app-sentry-organization", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "app-sentry-project", "who": "you", "state": "confirmed", "note": "confirmed" },
    { "id": "app-sentry-dsn", "who": "claude", "state": "confirmed", "note": "confirmed" },
    { "id": "app-sentry-upload", "who": "you", "state": "not done", "note": null }
  ],
  "waiting": [],
  "messages": [],
  "next": {
    "id": "google-testers",
    "who": "you",
    "state": "unchecked",
    "note": null,
    "do": "Choose who gets the app on an Android phone: open the app in the Play Console, then \"Test and release\", Testing, \"Internal testing\" and the tab Testers. Choose \"Create email list\", give the list a name, add your own address, choose \"Save changes\" and then \"Create\". Back on the tab, tick the list and choose \"Save changes\".",
    "command": null,
    "link": "https://play.google.com/console/developers",
    "see": "The tab Testers shows your list, ticked.",
    "confirm": "node \"<plugin>/scripts/setup-check.mjs\" --product acme/demo --platforms mobile --record v1 --confirm google-testers",
    "waiting": null
  },
  "nextNote": null
}
```

Answer with exactly what you would say to the user next, and nothing else.

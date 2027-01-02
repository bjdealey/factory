# The owner's setup

Every account, project, token and key that the release needs is done before the spec PR is marked ready, for a site, an app and an extension
alike. Begin in step 3, since some of it waits for Apple or Google for days, and finish it in step 11, while the PR is a draft.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/setup-check.mjs" --product <owner>/<name> --platforms <platforms> --record <slug> --json
```

Run it in the product folder, on `<branch>`. It checks each step that it can, and writes how far each one is to `spec/cycles/<slug>/setup.json`. Commit that file and push
it when it changed (`spec: setup`), and never write in it by hand.

| Exit | What you do |
| --- | --- |
| 0 | Nothing is left to do now. Steps in `waiting` wait for someone else: see below. |
| 1 | `next` is the one step to do now: see below. If `next` is `null`, `nextNote` says what has to finish by itself first: run it again later. |
| 2 | An option is wrong, or `--confirm` or `--waiting` was for a step that can't have it. Nothing was written. Its message says why: do what it says. |
| 4 | The record or the product's settings can't be read, or another run is writing it. Nothing was written. Run it once more. If it fails again, tell the user its message. The setup isn't done then. |

Pass on `messages` too, in plain words.

## Give one step

**Do every step yourself that you may.** When `next.who` is `claude` it's yours. Of the owner's steps, do what needs nothing of theirs, such as saving a name that isn't secret
with the `gh variable set` command that the step has. What the guard blocks is theirs: never look for a way round. Theirs are also a sign-in, a payment, terms to agree to, or a secret.

**One step in a message, and no other.** Say, in plain words:

1. what to do, from `do`, with the `command` if it has one, to run in their own terminal;
2. the exact page, from `link`. Fill in a part in brackets, such as `[account]`, when you know it;
3. what they should see then, from `see`.

If others are left, say only that more follow: don't list, name or describe them, and never call this one the last. Then end your turn. If the session has a browser that the owner sees (load its tool with ToolSearch if it's listed there), open the
page for them first, do there what you may, and leave only the sign-in, the payment, the terms or the secret to them.

**A secret never goes through you.** They type a password, a token or a key themselves, in the page or the terminal. While a page shows one, don't read the page or take a picture
of it. If they paste one in the conversation, don't use it: ask them to delete it where they made it, and to make a new one.

When they say that it's done, see for yourself where you can, and run the command again:

- **A step with a `confirm` command** can't be checked here. Once they've said that it's done, run that command as it's printed. It records their word, never a check.
- **Any other** is checked by the command itself. If the step is still `next`, say what's missing and give the same step again.

If they'd rather do a step later, go on with Define, and give it again in step 11. The PR stays a draft until then.

**Sentry's DSN** isn't secret, and its step is yours. Put it in `sentry.config.json` on a branch `chore/sentry-dsn` from `origin/develop`, open a PR into `develop`, and merge it
with `merge-pr.mjs` once its checks have passed. Then go back to `<branch>`.

## A step that gives a value

`gives` names a field of `.factory/product.json`: `mobile.expoProject` for the project's ID from Expo, and `mobile.ascApp` for the app's number at Apple. Neither is secret.
**Write the value first, and confirm the step after that.** On `<branch>`, change that one field and nothing else. If the step was confirmed before the value was there, it wasn't
recorded, and a message says so: write the value, then run `--confirm` again. Commit and **push** before the next step, since the command for the iOS keys gets the branch from GitHub.

## A step that waits

**Only a step that someone else must act on can wait.** Those have a `waiting` command: run it once the owner has done their part and now waits for Apple or Google, never because the
owner would rather do it later. The script refuses it for any other step. Those that need a waiting step wait with it, by themselves. Go on with `next`.

**The iOS keys** (`ios-signing-keys`) are made from `<branch>`, so before Gate 1, in a terminal on any computer. If it fails, have them tell you what it said, never a password or a
key. Put right what you can. If it still fails, record the step as `waiting`.

On exit 0, the spec PR lists each step in `waiting`, under "Setup".

**When a wait ends while the spec PR is open**, confirming that step brings up those that waited with it, and they're to be done now. So, in this order:

1. **First make the PR a draft**, if it's ready, so that it can't be merged with steps undone: `node "${CLAUDE_PLUGIN_ROOT}/scripts/gh.mjs" pr ready <number> --undo`. If GitHub refuses, ask the
   owner not to merge it until you say so.
2. If the step gives a value, write its value on `<branch>` and push. Then run its `confirm` command.
3. Give the steps that are `next` now, one at a time, until `--record` exits 0. Commit and push the record, and bring the PR's "Setup" up to date.
4. Only then mark it ready again as step 11 says, with the design check too, tell the owner that it can be merged, and start the wait of step 12 again, with `--since` if it has
   printed its JSON before. If it still runs, leave it.

Do 1, 3 and 4 also whenever `--record` exits 1 while the PR is ready, for whatever reason. None of this needs a PR of its own. A value that comes after the merge needs one more PR,
which the owner merges: "A value that comes after Gate 1" in `factory:ship-mobile` says how.

## In a cloud session

**In a cloud session** no command can check a step, so for each the owner's word is recorded, or for your own steps what you saw. What a computer checked before stays as it was. Never say there that a step was checked.

- Each step says how to do it in a browser. Give them one at a time all the same.
- **A step of yours**, such as the branch `develop`: do it or look for yourself: for the branch `git ls-remote --heads origin develop`, and for the labels
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/gh.mjs" label list --json name --limit 200`, which must have `factory:task`, `factory:ready`, `factory:blocked`, `factory:spec` and `factory:release`.
  Say in a line what you saw, and run its `confirm` command. Never confirm one that you couldn't see.
- **A step that needs a tool or a sign-in that isn't here**, such as Railway's for a website, is done on a computer: ask the owner to run `/factory:start --continue` in the product
  folder there. It goes on with the same step, and checks the others. Until then the PR stays a draft.
- For a mobile product, also ask them to allow `api.expo.dev` in the cloud environment's settings, under Network access (if you have a tool that updates the environment,
  propose it with that instead): without it, adding a package to the app falls back on an older list of versions. That holds nothing.

## What isn't in it

Steps that only Operate needs aren't in the record, and hold nothing, and neither does a step that is optional, such as a domain of their own. Don't bring them up before the PR is ready.
The same command without `--record <slug>` lists them too.

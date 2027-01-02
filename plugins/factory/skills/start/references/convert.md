# Adding the factory to a repo that exists

`/factory:start "<idea>"` in a git repo that isn't a product. The factory's files go **beside** what's there, in one PR
that the user merges: their files stay where they are, unchanged, and the PR says what it could affect of what's live. Every rule of the skill
holds, but for the guard: it isn't in this repo yet, so until the merge do only what this page says.

## Where it is

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs" --json
```

| It prints | What you do |
| --- | --- |
| `"adoption": "open"` | The PR is waiting. Show `next.text` with its link (`pr`). Ask nothing, change nothing, and stop. |
| `"adoption": "merged"` or `"define"` | It's in already. Do what `--continue` does: never ask for the idea again. If the rebuild there says that this folder is from before the merge, pass that on and stop. |
| `"adoption": "closed"` | Say `next.text` with the link, and ask whether to start again. If not, stop. If so, take what was settled before as your guesses (`git fetch origin factory/adopt`, then `git show FETCH_HEAD:spec/INTENT.md`, if that branch is still there), ask them to delete the branch `factory/adopt` on GitHub, since the PR would come from it again, and go on below. |
| an `error` that says GitHub couldn't be checked | Say so, and to run the same command again later. Stop. |
| any other `error` | Nothing has started, or a PR couldn't be opened. Run `git fetch origin factory/adopt`: if there is no such branch, go on below. If there is, the interview was held: write `git show FETCH_HEAD:spec/INTENT.md` to `.factory/adopt.intent.md`, say so, and go to "The PR" with the platforms, title and description in `git show FETCH_HEAD:.factory/product.json`, and for an extension its `extension.sites` and `extension.permissions`. |

## An extension needs a repo without code

If the idea is a browser extension, look at what's in the repo first. Beside a README, a licence, `.gitignore` and `.gitattributes`, it may have nothing. If it
has anything else, **don't offer to convert it, run nothing and change nothing**. Say that an extension can't be added to a repo that has code, since its
build and checks haven't been tried beside someone else's files, and give the way on:

- In a cloud session: on GitHub, make a new public repo with "Add a README" ticked, start a new cloud session on it, and run the same command there.
- On a computer: the same command in a folder that isn't in a git repo makes a new repo for it.

Then stop. The same holds if the interview below ends in an extension.

## Ask one question

Unless `.factory/adopt.intent.md` is here already, or they said yes to starting again just now, look at the README and what's in the repo, then ask:

- **Convert this repo:** the factory is added beside the code. Nothing of theirs moves or changes, and the
  new product can use it.
- **Make a new one,** on a computer only: this repo stays as it is. Then it's a new product: go to step 1, and run step 3 in the
  folder that holds this repo, never inside it.

In a cloud session, don't offer the second: a repo can't be made from there. Ask only whether to convert this one. If they don't want either, stop.

Ask that alone, and end your turn. Don't say yet what you'll ask later, such as the stores or an identifier.

## The interview

If `.factory/adopt.intent.md` is here, the interview was held: show it, ask only whether it still holds, and go on.

Otherwise **read the existing code first**: what it does, who uses it, how it's tested and run, where its data and design are. Then
do step 1 (and 2, if needed) with these differences:

- No name to settle: the product takes the repo's.
- What the code answers, you don't ask. Guess from it, and have them confirm. The look is still your first question: keep it, or what should it be like?
- Decide yourself what the product reuses from the code, and list it under "Decided for you". What's here now stays as it is unless they say otherwise.

On their yes, write the confirmed intent to `.factory/adopt.intent.md`. Give it a section "Already in this repo" with what you
found, and end it with the title, the platforms and, for `mobile`, the stores and the identifier, or, for
`extension`, the sites and permissions. A new session needs them.

## The PR

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/adopt-repo.mjs" --platforms <web|web,api|mobile|extension> --title "<title>" --description "<one line from the intent>" --intent .factory/adopt.intent.md
```

For `mobile`, add `--app-id <identifier> --stores <ios,android>`. For `extension`, add `--sites "<site>,<site>"`, and `--permissions <alarms,notifications>` if it
needs any. It works in a folder of its own, so this checkout doesn't change.

| Exit | What you do |
| --- | --- |
| 0 | Give the link (`pr`). Say that **they** merge it, never you, that it says what it adds and what it could affect of what's live, and what comes after: on a computer, `git switch main` and `git pull` in this folder; then a **new** session in this repo, with `/factory:start --continue`. The guard is only on in a session that started with it. Stop, and don't wait for the merge. |
| 1 | Nothing changed. Show every `problem` with its `fix`. If it says that the branch `factory/adopt` has other sites or permissions, show the user both lists, ask which they want, and do that fix. The other fixes are for `main`, so they're the user's: make one only if they ask for it, in a PR that they merge. Say that the same command goes on from here. In a cloud session give them the intent in a code block too, since this machine can go away: they can paste it with the command. Stop. |
| 2 | An option is wrong: correct it and run it again. |
| 4 | GitHub couldn't be reached, or refused. Run it once more: it goes on from where it was. If it fails again, pass on its `error`, in a cloud session with the intent in a code block, and stop. |

## After the merge

For `--continue`, before anything else of the cycle. If this same conversation opened the PR, or got the merge with a pull, the guard isn't on here:
ask for a new session, as above, and stop.

`git ls-remote --heads origin factory/spec` prints a branch when Define has begun: then skip the rest of this page. Otherwise:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/adopt-repo.mjs" --finish
```

It checks that the merge kept every file of theirs, then makes `develop`, the labels and the ledger. It's safe to run again.

- Exit 0: tell them any `warnings`, then make the branch and go on with the setup in step 3, one step at a time, and step 4.

  ```bash
  git switch --no-track -c factory/spec origin/main
  git push -u origin factory/spec
  ```

  If the first says that the branch exists, an earlier session made it: `git switch factory/spec`.

  From here on `spec/INTENT.md` is the interview's result. Read it with the existing code before you write the spec, and never ask for it again.
- Exit 1: show each `problem` with its `fix`, and stop. Never put a file back yourself.
- Exit 4: GitHub couldn't be read. Say so, and that `/factory:resume` goes on once it can be. Stop.

# A feature on a released product

`/factory:start "<feature>"` in a product repo. The steps and rules are the skill's own; this says what
differs. `<slug>` names the feature: two to four lowercase words joined by hyphens, at most 50 characters,
no folder of that name in `spec/cycles/`, no branch `factory/spec-<slug>` on `origin`, and never `v1`.
`<branch>` is `factory/spec-<slug>`.

## Start the cycle

It must be the product's own checkout, with the guard on (see the rules). There's no machine check, no
new repo and no setup checklist. Run these two:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" rebuild
```

If it fails, pass on its message and stop: on exit 4 GitHub couldn't be read, so what's in progress isn't
known.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" new-cycle
```

If it refuses, a release, a feature or a block is still in progress, and nothing changed. Say what, from
its message, and that `/factory:resume` carries on with it. Then stop: ask nothing, and change nothing.

The ledger is now at stage `gate1`. Never set it to `define`: in that stage the guard lets Claude edit
the product's Claude settings.

For a mobile product or an extension (`mobile` or `extension` in the platforms of `.factory/product.json`), skip the check of staging below, since it has none, and
go on with the interview. For any other, in a cloud session (`CLAUDE_CODE_REMOTE` is `true`), check now that Verify will be able to reach staging, so
that it doesn't stop later while the user is away:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/preview-web.mjs" --timeout 0
```

Only two answers matter here. Go on with the interview whatever the user decides:

- `"problem":"network"`: this environment doesn't allow staging's host. If you have a tool that updates the
  cloud environment, propose that host with it, and the user is asked to approve. Otherwise ask them to allow
  it under Network access in the environment's settings.
- Exit 3: staging's address isn't known. Ask them to set `STAGING_URL` in the environment's settings before
  they merge the spec PR.

## Step 1: the interview

First look for issues left blocked from before:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/gh.mjs" issue list --state open --label factory:blocked --json number,title
```

If there are any, list them for the user first: they'd stop this feature's Verify until they're fixed or
closed.

Then read the request, `spec/`, `CONSTRAINTS.md`, `docs/adr/` and the code it touches. Invoke
`agent-skills:interview-me`, with these factory overrides: ask only what the request and the repo leave open
and step 1 of the skill says is theirs to decide, **at most 3 questions** in all, one at a time, and none if nothing is open. The look is the product's own: ask about it only when the request changes it. Settle the
rest yourself, and list it under "Decided for you" in `spec/features/<slug>.md`. Then restate the feature in a few lines, with what's out of scope, and get the user's explicit
yes. If they'd rather not go on, run `ledger.mjs rebuild`, which makes the product released again, and stop.

Skip steps 2 and 3.

## The branch and its draft PR

```bash
git fetch origin main
git switch --no-track -c <branch> origin/main
```

Write `spec/features/<slug>.md`: the outcome, who it's for, what they can do, "Look", how it's checked, "Decided for you"
and what's out of scope. End it with this table, which says for each file whether the feature changes it:

```markdown
## What it changes

| File | Change |
| --- | --- |
| `spec/SPEC.md` | <what, or "none"> |
| `CONSTRAINTS.md` | <what, or "none"> |
| `spec/design/` | <the screens that it adds or changes, or "none"> |
| `spec/interfaces.md` | <what, or "none"> |
| `docs/adr/` | <what, or "none"> |
```

Commit, push, and open the PR at once, as a draft. Its state on GitHub is the feature's state, so a new
session finds it, and a draft can't be merged by accident. Its body for now is one line: "Being written. It
will be marked ready for review."

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/gh.mjs" pr create --draft --base main --head factory/spec-<slug> --title "Spec: <feature>" --label factory:spec --body-file <body file>
```

### An extension that needs another site or permission

Only for a product with the platform `extension`. What it can reach changes here, in Define, or not at all: Build can't change it. If the feature
needs another site or permission, the restated feature in step 1 names it, so that the user's yes covers it, and says what a `*.` in a
site takes in. A path limits only where the script runs: the service worker can read the whole host, as the signed-in user. Ask for the least that works, and
drop what's no longer needed.

On `<branch>`, change only `extension.sites` and `extension.permissions` in `.factory/product.json`. Never change `extension.key`: with another key it's another
extension, and what people saved is gone. Commit and push it, then run the command in [pr-body.md](pr-body.md), under "An extension": it refuses what
`new-repo.mjs` refuses, and a changed key. If it refuses a site or a permission, don't look for a way round: tell the user, and leave that out of the feature.

## Steps 4 to 10

Do steps 4 to 7 only for the files the table says the feature changes, and change only what the feature
needs. If a step shows that the table was wrong, correct it. Then:

- **Step 5b, the screens:** draw only those that the feature adds or changes, in the product's own look. When it changes none, draw none and ask nothing: the table says "none"
  for `spec/design/`.
- **Step 8, the doubt review**, is never skipped here either. Add `spec/features/<slug>.md` to the files its
  prompt names, say "the feature in `spec/features/<slug>.md`" in place of "the product spec", and add that this
  file, not `spec/INTENT.md`, says what the user asked for.
- **Step 9, the plan:** ask for "the feature in `spec/features/<slug>.md`" in place of "the product", with
  that file in the list. Every requirement in it is covered, and nothing else is planned. `tasks/plan.md`
  holds this feature's plan alone.
- **Step 10** is the same. An issue of the same key from an earlier cycle isn't reused.

## Step 11: ready for review

Check the design first, as step 11 of the skill says: on exit 3 the PR stays a draft. The PR is open already, so write its real body from [pr-body.md](pr-body.md), then mark it ready:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/gh.mjs" pr edit <number> --body-file <body file>
```

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/gh.mjs" pr ready <number>
```

If GitHub refuses that, ask the user to press "Ready for review" on the PR before merging it, with its link,
and go on. Then record the gate as in step 11, and wait as in step 12.

## Step 12: if the PR is closed

`closed` drops the feature: run `ledger.mjs rebuild`, which makes the product released again, instead of
`set-stage define`. Say that the feature is dropped, that its issues stay parked as `factory:planned`, and
that reopening the PR and running `/factory:start --continue` picks it up again.

## `--continue`

[sequence.md](sequence.md) says where the feature got to. For a feature, these rows read:

| Step | Done when |
| --- | --- |
| 1 Interview | `spec/features/<slug>.md` is listed |
| 3 Repo and setup | always |
| 4 to 7, but for 5b | the file is listed, or the table in `spec/features/<slug>.md` says "none" for it |
| 5b Screens | as there, or the table says "none" for `spec/design/` |
| 11 Spec PR | the PR is open and not a draft |

## Merged without an approval

The spec PR merged before it had its approval file, or it's from before 0.11.0. Nothing was approved, and what it
wrote is on `main` already. Finish it in another spec PR: choose a new `<slug>`, start `<branch>` from
`origin/main`, and do the steps from "The branch and its draft PR" on. In `spec/features/<slug>.md`, write up the
feature from what's on `main` and in the merged PR, and ask the user nothing that those answer. The issues the
merged PR made, if any, stay parked: once the new ones exist, close each one they replace with
`gh.mjs issue close <n> --reason "not planned"`.

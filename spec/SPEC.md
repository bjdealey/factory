# Spec: factory self-improvement, cycle 5

## Objective

The owner steps in twice: at the spec PR and at the release PR. Everything that now pulls them back in moves before Gate 1, is
done without them, or is held back until the release PR is truly ready.

The contracts are in [interfaces.md](interfaces.md), under "Cycle 5". "The settings" are `.factory/product.json`. "Between the gates" is from the merge of
the spec PR to the release PR being ready for review.

## What was measured (1 and 2 January 2027)

| Fact | How it is known |
| --- | --- |
| A browser extension's first release had six messages from the owner after Gate 1, and a PR that the owner had to merge | session, read |
| A mobile product asked for its Expo project, token, Apple app and signing keys only after its release PR was open, and the owner merged at least three more PRs | session, read in part |
| Of 9 issues blocked in those two products, two needed a test removed, as the plan said, two an edit in `spec/`, two met a full disk and one a conflict | GitHub, read |
| Verify stopped after two fix rounds with 59 of 210 approved calls left. Observability found new problems in each of three rounds | GitHub, read |
| `decide` blocks at two rounds whatever the budget, and the constraint check has no way to allow a removal that was approved | code, read |
| Neither the plan's check nor the planner's rules mention `spec/` or removing tests in a new product | code, read |
| `dossier.mjs` opens the release PR as ready at once. Its own checks start only then, and one failed after the owner had been told to merge | code and GitHub, read |
| The step for iOS signing keys clones `develop`, which has Expo's ID only after Gate 1 | code, read |
| Claude posts and merges as the owner, so GitHub can't tell the two apart, and sends the owner no notification for it | code, read |
| A Build run leaves no sign of life on GitHub between its start and its end, but its merges, PRs and comments do | code, read |

Not tried: making the iOS keys from the spec branch. If it fails, things are as they are today.

## Requirements

### R1 The owner approves how it looks

1. Define draws the product's key screens before the interfaces step: one self-contained page each in `spec/design/`, with a picture of it. They show
   real text and sample data, in the product's own style, and load nothing from the network. For an extension, a screen on a site is drawn on a page
   made up for it, never a copy of the site's.
2. Each key screen has the states that apply: the first use, with nothing in it yet; in use; nothing found; and failed. Each says what the user does next.
3. `check-design.mjs` refuses a missing screen, state or picture, a page that loads something, and a picture older than its page. It makes the pictures, and runs before Gate 1.
4. The interview asks about the look first: what it should feel like, and what it should sit beside or resemble. Define then shows the
   pictures and goes on only with the owner's explicit yes. The spec PR shows them too.
5. A feature draws only the screens that it adds or changes, and none when it changes none. It says so in its spec.
6. An issue that makes a screen names it, and the implementer and the reviewers get its page and picture. Design files are protected, as all of `spec/` is.
7. Verify compares each built screen with its picture. Blocking are only things that can be named: a missing element or state, another order, text that is cut off or
   overlaps, or a screen that isn't styled. Taste is a warning.
8. The look starts from one real product, never from a description. Define finds the reference itself: a shipped screen that solves the same problem. It measures that screen, rebuilds it as an exercise, and goes on when the rebuild matches by measurement. After three tries it takes another reference, once. If that fails too, it goes on, and the spec PR says so. Then the product's own content, colours and name go into those measurements. Nothing of the reference is kept in the repo or copied: no picture, text, logo or artwork.
9. A separate critic judges the pictures before the owner sees them, beside the reference, and doesn't know what the drawing session thought. Its blocking findings are fixed, and it looks at the final pictures once more.
   For a product that exists, it also names what the user can do today and no longer could. That blocks, unless the spec drops it.
10. Each screen is drawn in dark as well, where the product has it, and at the width that it really has.
11. Everything on a drawn screen that can be pressed, filled in or followed says what it does, and has to work in the built product. Each belongs to an issue, has a flow that uses it, and is tried by Verify. One that
    does nothing, or the wrong thing, blocks the release. One that couldn't be tried, because it needs a payment, a real account, a device or another company, is named in the release PR, and never counted as working. Any other reason counts as untested, and blocks.
12. When the owner drops something drawn after Gate 1, in a comment on the release PR, Verify no longer expects it. The release PR lists what was dropped, with the comment.

### R2 Define asks less, and asks it better

1. Define settles storage, libraries, structure, limits and names itself, and lists each under "Decided for you" in the spec PR, in plain words, where a comment changes it.
   It asks only about what the product does, how it looks, who it's for, what costs money, what it may reach, and what can't be undone.
2. Steps for the owner come one at a time: what to do, where (the exact page), and what they should see then. Claude checks the result where it can before giving the next one.
3. Claude does every step that it's allowed to. For a sign-in, a payment, terms or a secret, it opens the page, if it has a browser, and leaves only that to the owner.

### R3 Setup is done before Gate 1

1. Every account, project, token and key that the release needs is done before the spec PR is marked ready, for every platform. Steps that only Operate needs don't hold it. The spec PR is a draft until then.
2. The one exception is a step that waits for someone else, such as Apple's approval. It's recorded as waiting in
   `spec/cycles/<slug>/setup.json`, listed in the spec PR, and holds the release PR as a draft (R6).
3. A waiting step that gives a value for the settings, such as the app's number at Apple, needs one more PR that the owner merges, since Build may not change that file. The spec PR says so beforehand.
4. The iOS keys can be made from the spec branch before Gate 1. If that fails, the step counts as waiting.
5. A step that can't be checked is recorded as confirmed by the owner, never as checked. In a cloud session every step is of this kind.

### R4 Build can finish what was approved

1. The plan's check refuses an issue whose likely files include a protected path, and one whose criteria or Verify command need a change in `spec/`. The message says which, and what to do instead.
2. An issue that must remove tests or assertions lists them as `removesTests`: each file, and the test's name unless the whole file goes. The spec PR shows the list under
   "Tests this removes", with the reason. `approval.json` holds it, and only a file on `main` counts.
3. The constraint check allows exactly those removals, and only in the PR of the issue that lists them, both in review and at the merge. Everything else stays refused, as today.
4. A finding from Verify never becomes an issue that Build can't do: one whose fix needs a protected file is `fixBy: "you"`.

### R5 Build and Verify recover by themselves

1. Moved to the next cycle: removing worktrees whose work has merged.
2. An agent that finds the disk full, or GitHub or a limit in the way, doesn't use up an attempt. The issue stays ready for the next run.
3. A blocked issue is tried once more by itself, starting from why it stopped, before the owner hears of it. Once per issue and cycle. Not for one that only the owner can unblock.
4. Verify may go up to five rounds while the approved calls last. Every Verify after the first counts against the calls that the spec PR approved for Build, so five rounds never spend more than the owner saw. It stops early when a finding comes back that an earlier round had fixed.
5. The first round of observability goes through every place in the release that handles a failure, and reports all at once. Later rounds look at what changed.
6. A failed check on `develop` or on the release PR goes through Build as an issue, in the same rounds. No session opens a PR for the owner to merge, unless it needs a protected file.
   Then it says so in one sentence, and everything else goes on meanwhile.
7. When Verify finds something that only the owner can fix, all the rest is fixed first. The owner hears of it once, when nothing else is left.
8. Between the gates, no skill asks the owner whether to fix, retry or go on. It does what it would have recommended.

### R6 A release PR that can be merged is ready

1. The release PR opens as a draft. `release-ready.mjs` marks it ready only when every check on its head has passed, its head is the commit that Verify checked or differs from it only by the version bump, and no setup step is
   waiting. GitHub itself refuses to merge a draft.
2. The owner hears of Gate 2 only then, and until then no command or summary says that there's a PR to merge. Before the factory merges anything into `develop`, or files a fix, the PR becomes a draft again. If someone else moves `develop`, the session does that when it sees it.
3. Waiting setup steps are tick boxes in its body. The owner ticks them, also on a phone, and the session goes on. Claude never ticks one, and a new body keeps the ticks that are there.
4. Its body starts with "Try it": three to five steps, each with what to do and what should then be seen. They come from what Verify really did on the built product, cover the first use,
   and name what nothing found looks like.
5. An old release PR that is open and ready when the plugin is updated is handled as before.

### R7 Two sessions never work at once

1. Two sessions never run Build or Verify at once. A run claims the product on the spec PR before it spends anything, and of two claims the earlier wins. A claim
   without a sign of life from its own run for two hours is over, and that run stops when it wakes. Claims that can't be read count as taken.

### R8 Shipping

1. The version is 0.14.0. The guard doesn't change, and neither does its version.
2. A product that is between the gates when the plugin is updated carries on. One without design files, `setup.json` or removals in its approval behaves as today.

## Tech stack

Plain Node.js 22 or later with `node:test`, no runtime dependencies. Pictures are made with the Playwright that the product has, or the cloud session's own. A mobile product has none, so on a computer Define
puts one in a git-ignored folder under `.factory/`.

## Commands

    npm ci
    npm test
    npm run lint
    npm run typecheck
    npm run workflows          copies shared code into the workflow scripts
    claude plugin validate plugins/factory

## Testing strategy

- Each requirement gets a test that fails on today's code and passes after the change.
- GitHub is the stand-in that the tests have. Claims, drafts, tick boxes, retries and removals are tested through it, also when it fails halfway.
- What a skill says is tested by its skill test and, where the choice matters, by an eval.
- Existing tests change only where a requirement changes what they assert, and the commit says which.

## Boundaries

- **Always:** fail closed. An approval, a claim, a check or a setup step that can't be read is not approved, taken, not passed and not done.
- **Ask first:** any change to the guard. None is planned.
- **Never:** merge into `main`, tick the owner's box, enter a secret, post the owner's words, or remove work that isn't on GitHub.

## Success criteria

1. Each of the blocked issues above that the plan caused is refused by `create-issues.mjs --check`, or allowed by its approved removal, in tests made from them.
2. A removal that isn't in the merged approval, or is in another issue's PR, is refused, in tests.
3. Two runs that start together leave one going, in every order of their calls to GitHub. A new run takes over from a dead one, and the dead one stops when it wakes. In tests.
4. A release PR with a check running, failed or missing, a moved head or an open box stays a draft, and one with only the version bump since Verify becomes ready, in tests.
5. Verify's third round runs when calls are left, and a finding that comes back stops it, in tests.
6. The evals show Define asking about the look and not about storage, and giving one setup step at a time.
7. A rebuild that is off by more than the limit is refused, and so is a drawn control without an issue. A control that Verify saw fail, or that it doesn't mention, keeps the release PR from opening. In tests.
8. `npm test`, lint, typecheck, `claude plugin validate` and the skill evals pass, on Linux and Windows where they run today.

**Not proved before release:** that the owner is needed only twice. The next product shows it. Nor the iOS keys before Gate 1. That the screens look designed was tried by hand on one product's popup, and the owner judges each one.

## How the pipeline applies to this repo

As in cycles 1 to 4: this repo has no ledger, `develop` or staging. Work happens on one branch, one commit per
issue, each reviewed before the next. `npm test`, lint and typecheck stand in for `factory:check`, and CI plus the
criteria above for Verify. One PR into `main` is Gate 2.

## Out of scope (deferred)

- **Letting Build change a protected file.** One that couldn't be foreseen still needs the owner.
- **Signing up to services, or making keys, for the owner.**
- **Cleaning up worktrees, going on without the computer, progress updates with pictures, phone notifications, and counting how often the owner was needed.** They didn't fit under the cap. They're the next cycle, 0.15.0, and are written up in
  [docs/next-cycle.md](../docs/next-cycle.md). Until then a run that was cut off waits for `/factory:resume`, in any session, a cloud one included.
- **Closing the gap when someone else merges into `develop` while no session is open.** The release PR can then be ready until a session opens, with work that Verify didn't check.
- **Desktop, and public store releases.**
- **New screens for products that are already released**, until they get a feature that changes them.

# Spec: factory self-improvement — cycle 1

## Objective

The first pilot needed 38 messages from its owner between the two gates. Five plugin faults caused
much of that. This cycle fixes them. The user is the owner of a factory product; success is that none
of the five can stop a run, or call the owner, in the way it did.

The contracts these requirements share are in [interfaces.md](interfaces.md).

## Requirements

### R1 Staging Sentry check

**Fault:** Verify's observability check asks for a Sentry release for `develop` and for a test event
sent to `/api/debug-sentry`. The product template ships neither, and the tester has no way to read
Sentry. It blocked five of the pilot's first six Verify runs.

1. The web template's API answers `POST /api/debug-sentry` outside production, and 404 in production.
2. A `staging-sentry.yml` workflow in the web template sends one test event to staging, and passes
   only when Sentry returns that event with staging's commit as its release and `staging` as its
   environment.
3. The workflow starts only by `workflow_dispatch`
   ([ADR 1](../docs/adr/0001-dispatch-from-verify.md)).
4. `verify-plan.mjs` checks Sentry's setup once staging runs `develop` HEAD: the DSN, the two
   variables and the read token's name. Anything missing gives `next: "blocked"` with one `fix` that
   lists all of it, before any agent is called.
5. With the setup complete, `verify-plan.mjs` starts the workflow and waits for it. A failed run
   blocks with one `fix`. A passing run for the same commit is reused.
6. A product made before this cycle has no such workflow. Its setup is still checked, but the live
   test is skipped with a warning that reaches the release dossier. It is never blocked for the
   missing files.
7. If Sentry's API can't be reached or refuses the token's scope, that is a warning too, not a block:
   the product isn't at fault.
8. The observability agent no longer looks for a release or an event. It checks only that the
   features in this release report their errors.

Source maps on staging aren't checked. The test event comes from the API, which runs its TypeScript
directly, so it would prove nothing about them.

### R2 Fix loops per release

**Fault:** the limit of two fix loops counts from Gate 1. Once the first release has used them, no
later release gets any.

1. Only found-in-verify issues created after both Gate 1 and the previous release count.
2. With no previous release, the count is as today.
3. Within one release the limit stays 2, and closing the session doesn't reset it. A hotfix released
   in between starts the count again: its release is the previous one from then on.
4. If the previous release's date can't be read, `verify-plan.mjs` exits 4, as for any unreadable
   GitHub fact. It never guesses 0.

### R3 Every blocking finding gets a fix attempt

**Fault:** when the last review round finds a problem, Build blocks the issue without trying to fix
it, and records only the first finding.

1. After a review with blocking findings, an implementer tries to fix them, then the reviewers that
   blocked, or crashed, review again. An issue gets at most 2 fix attempts and 3 review rounds.
2. A fix attempt that fails or crashes counts as one of the 2. If one is left, it runs next, told what
   the last one said. If none is left, the issue is blocked.
3. A round in which reviewers only crashed uses a review round but no fix attempt.
4. An issue is blocked for its findings only when no fix attempt or review round is left. A new
   blocking finding in the last review still blocks. Nothing merges with a blocking finding.
5. The block reason, as it reaches the GitHub comment, starts with the number of remaining findings
   and lists up to 10 with file and line, each cut to 150 characters, then how many more there are.
6. The agent-call budget still caps the run, and an issue that runs out is `interrupted`, as today.

### R4 Quality gate stops only for work it can judge

**Fault:** in one cloud session the gate blocked finished turns 40 times, 39 of them for three tests
that fail only in that container. It also held read-only reviewers, once for 38 minutes.

1. **Nothing left to merge:** the gate doesn't run when the tree is clean and merging `HEAD` into the
   base branch would change nothing, which is the state after a squash merge.
2. **Already given up:** when the gate lets a stop through after 3 blocks, it remembers which tests
   failed. A later stop on that branch whose failures are all among them isn't blocked. It gets a
   message naming them, and saying CI decides.
3. A failure outside that set blocks as today, with its own 3 tries.
4. Only test failures are remembered. Typecheck, lint, format, timeouts, a run with unhandled errors,
   and output the gate can't read test names from always block as today.
5. Sets are kept per branch, for the 20 most recent. Only a pass on that branch clears its set.
6. **Subagents:** `SubagentStop` checks only an agent whose folder belongs to a linked worktree other
   than the session's own, as with Build's implementers and fixers. An agent sharing the session's
   tree is let through; the session's own `Stop` checks that tree.
7. The gate still exits 0 on unreadable hook input, and still never needs the network.

### R5 Guard reads Railway host patterns correctly

**Fault:** `guard.mjs` reads the escaped dots in the pattern `\.up\.railway\.app` as the folder
`.railway/`, and blocks the command as D8. That stopped the plugin's own setup step.

1. A search pattern for a `railway.app` host, with escaped dots, isn't a secret path.
2. The Railway CLI's own files, such as `~/.railway/config.json` and
   `C:\Users\me\.railway\config.json`, stay blocked, and so does every other case in
   `tests/guard/cases.json`.

### R6 Shipping

1. `plugin.json` and `package.json` move to 0.10.0, and `guard/VERSION` to 1.3.0.
2. The README and the skill references describe the new behaviour. No text still says the old one.
3. The README says how an existing product gets these fixes.

## Tech stack

Plain Node.js 22 or later with `node:test`, no runtime dependencies. Product templates use React,
Vite, Hono, TypeScript and pnpm. GitHub Actions runs CI on Linux and Windows.

## Commands

    npm ci
    npm test
    npm run lint
    npm run typecheck
    npm run workflows          copies shared code into the workflow scripts
    claude plugin validate plugins/factory

## Project structure

- `plugins/factory/`: the plugin. `guard/` and `templates/` are copied into product repos.
- `tests/`: one folder per part of the plugin.
- `spec/`, `docs/adr/`, `tasks/`: this cycle's Define output.

## Code style

ES modules with `// @ts-check` and JSDoc types. Decisions are pure functions, apart from the code
that reads GitHub or git, so tests need neither:

```js
/** Whether every failure is one the gate already gave up on. */
export const allKnown = (failures, known) =>
  failures.length > 0 && failures.every((name) => known.includes(name));
```

## Testing strategy

- Each requirement gets a test that fails on the current code and passes after the change.
- GitHub, Sentry, pnpm and the ledger are stubbed. No test uses the network.
- Existing guard, quality-gate, Build and Verify tests stay. One changes only where a requirement
  above changes what it asserts, and the PR says which.
- Stubs can't show a real Sentry round trip or a real `SubagentStop` payload. Both are captured once
  before Gate 2 (success criteria 8 and 9).

## Boundaries

- **Always:** keep hooks free of dependencies; keep Windows working; regenerate workflow copies.
- **Ask first:** any change to a gate, a guard rule not named here, or a repo's protection.
- **Never:** remove a guard case, let a blocking finding merge, or print a secret.

## Success criteria

1. A dry run of Verify on a product with no Sentry DSN blocks with 0 agent calls and one fix.
2. A product without `staging-sentry.yml`, with Sentry set up, reaches `next: "verify"` with a warning.
3. With loop markers 1 and 2 from before release v0.1.0, a blocking finding in the next release gives
   `next: "fix"` and loop 1.
4. A Build dry run whose second review blocks starts a second fix, and merges when the third review
   is clean.
5. Replaying the pilot's three failures: after 3 blocks, the next stop on that branch isn't blocked;
   with a fourth failing test added, it is.
6. A `SubagentStop` from the main checkout runs no check; from a linked worktree with work, it does.
7. The command that searches for `\.up\.railway\.app` is allowed, and every existing guard case has
   its old verdict.
8. `staging-sentry.yml`, run on `factory-sandbox` from this cycle's code, passes once, and fails once
   with a wrong commit. This needs the owner's sandbox, and happens before Gate 2.
9. The fixture for criterion 6 is the payload Claude Code really sends for an agent in a worktree.
10. `npm test`, lint, typecheck and `claude plugin validate` pass, on Linux and Windows.

## How the pipeline applies to this repo

This repo is a plugin, not a product made by `new-repo.mjs`. Build and Verify's workflows refuse it,
because it has no ledger, `develop` or staging. This cycle keeps the factory's gates and roles, with
these substitutions:

| Factory | Here |
| --- | --- |
| `develop` | `claude/optimistic-turing-2nwyop`, restarted from `main` after Gate 1 |
| One PR per issue into `develop` | one commit per issue on that branch, each reviewed before the next |
| `factory:check` | `npm test`, `npm run lint` and `npm run typecheck` |
| Verify on staging | this repo's CI, plus the success criteria above |
| Release PR (Gate 2) | one PR from that branch into `main`, a draft from the first commit so that CI runs on both systems after each issue; the owner merges it |
| Ledger | issue labels and the two PRs |

## Out of scope (deferred)

- **Cloud support:** plugin scripts on REST, merging into `develop` from the cloud, instructions for a
  session where the plugin isn't installed. Next cycle; this one has already run into it.
- **Adding the Sentry test to existing products:** their `app.ts` is their own, so no command can safely
  add the route. Later, if the warning proves too weak.
- **Source maps on staging.** Needs an error raised in the browser bundle.
- **Setup:** checked tokens, filled-in commands, Operate's scheduled tasks. Next cycle.
- **Budget:** carrying on automatically within the budget approved at Gate 1. Next cycle.
- **Design step** in Define. Needs the owner's decisions.
- **Feature route** after a release. Needs the owner's decisions.
- **Verify's late and repeated findings.** Needs a definition of regression first.

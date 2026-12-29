# Interfaces

## Debug route (web template, API)

`POST /api/debug-sentry?id=<digits>`

| Case | Answer |
| --- | --- |
| `release.environment` is `production` | 404, the same body as an unknown API route |
| `id` missing, or not 1 to 20 digits | 400 `{ "error": "bad id" }`; nothing is reported |
| A report was accepted less than 10 seconds ago, or 20 since the process started | 429 `{ "error": "too many requests" }` |
| Otherwise | reports one error through `onError`; answers 202 `{ "id": "<id>" }` |

The error's message is `factory staging check <id>`, and nothing else from the request reaches Sentry.

## `staging-sentry.yml` (web template)

- **Trigger:** `workflow_dispatch` on `develop`, with a required input `sha`, the full commit staging
  runs. The run name is `staging-sentry <sha>`, which is how a run is matched to a commit.
- **Reads:** variables `STAGING_URL`, `SENTRY_ORG`, `SENTRY_PROJECT`, and the repo secret
  `SENTRY_READ_TOKEN`, which setup already asks for.
- **Result:** the run's conclusion, and one annotation from the script. The log never holds a token, a
  Railway address or event data.

## `scripts/staging-sentry.mjs` (web template)

`node scripts/staging-sentry.mjs --sha <sha> --id <digits>`, with the settings above in the
environment. It checks that `/healthz` reports the commit, posts the test event, then asks Sentry for
it for up to 3 minutes. On 429 it tries the post again within that time.

| Exit | Meaning | The run |
| --- | --- | --- |
| 0 | the event arrived with the right release and environment | passes |
| 1 | it didn't arrive, or with the wrong release or environment; or the route kept answering 429 | fails, naming which |
| 2 | bad usage or a missing setting | fails |
| 3 | Sentry's API couldn't be reached, or refused the token | passes, with the annotation title `sentry-unreadable` |

## `verify-plan.mjs`

One new check, `sentry`, after `staging` and only for web products:

| Situation | `ok` | `fix` |
| --- | --- | --- |
| Newest run for this commit passed | true | |
| It passed with the annotation `sentry-unreadable` | true, with a warning | |
| It passed without the script's own notice that the event arrived | true, with a warning | |
| The workflow isn't on `main`, so GitHub can't start it | true, with a warning | |
| It's on `main` but not on `develop` | false | restore it on `develop` |
| No DSN, variable or secret name | false | every missing one, with its setup command |
| The run failed | false | its annotation, the run's URL, and to run `/factory:verify` again |
| Still going after 15 minutes | false | run `/factory:verify` again |

It dispatches with `--ref develop`, and then only accepts a run with a higher id than any it saw before
the dispatch. A failed run is started again only by the next `/factory:verify`. Listing secrets reads
their names only. `staging-sentry` runs never count as a reason why Railway hasn't deployed.

The workflow's `args` gain `warnings: string[]`, which Verify adds to its result's `warnings`, so they
reach the dossier. `loop` follows R2.

## Quality gate state (`.factory/quality-gate.json`)

Local and never committed. It gains `givenUp`, beside `sessions`:

    { "sessions": {}, "givenUp": { "<branch>": { "failures": ["<file> > <test>"], "at": "<ISO>" } } }

An older file, without `givenUp`, reads as empty. The gate reads the file again just before each write
and changes only its own entries, because worktrees share it and a check can take minutes. A failure's name is taken from Vitest's `FAIL`
lines without project label, timing or colour, and with `/` in paths.

## Block reason (Build)

    3 blocking finding(s) left after 2 fix attempt(s): src/a.ts:12: <problem>; src/b.ts:4: <problem>

With more than 10, it ends with `; and <n> more`. It fits in the comment whole: the limit on the reason
grows to hold it. A reviewer that never answered is reported as today. The workflow's `reviewRounds`
arg defaults to 3, and `build-plan.mjs` passes that; a new `fixRounds` defaults to 2.

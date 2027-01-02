# The release dossier

The release PR's body (SPEC-verify). It tells the user everything they need to decide Gate 2,
so they never have to open another page to merge with confidence. `scripts/dossier.mjs` renders and
checks it; never write or edit one by hand.

## Where each section comes from

| Section                       | Source                                                                                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gate 2 line                   | the version: the release lead's bump, else `package.json` on `origin/develop`                                                                                                                             |
| The short list at the top     | counts what ships and names what to read before merging: high-risk issues, known risks, launch notes, migrations and factory files |
| What ships                    | `factory:task` issues closed as completed since the previous release was published                                                                                                                        |
| Evidence                      | the CI run on develop, staging's SHA, and each check's `evidence`, folded                                                                                                                                     |
| Risks and how they're handled | high-risk issues that ship; the Gate 1 PR's "Known risks"; the release lead's launch notes; every warning from the checks, folded                                                                                 |
| Migrations                    | the migrations changed since the last tag, and whether the release lead reviewed them                                                                                                                     |
| Factory files changed         | files the release changes (`origin/main...origin/develop`) under `.claude/`, `.factory/hooks/`, `spec/`, `CONSTRAINTS.md`, `release*.yml` or `sentry-issues.yml`: the paths the constraint check protects |
| If it goes wrong              | the previous tag: the automatic rollback and the command the user runs; a first release says there is nothing to roll back to                                                                             |
| Budget                        | the ledger's `runs[]` since the previous release, against `budget.mjs`'s weekly allowance and 30% cap                                                                                                     |
| Not in this release           | open `factory:planned` issues                                                                                                                                                                             |

## For a product with drawn screens

"Evidence" also says how many of the controls on those screens worked, and lists those under "Not tried", each with its reason, and under "Dropped since the design", each with the
owner's comment and the issue. The short list at the top counts both.

## For a mobile product

There is no staging, no production and no way back to an earlier build, so four parts differ:

- the Gate 2 line says that merging sends the version to testers, and on which stores;
- the short list at the top adds what each store still needs from the user, from `.factory/product.json` on `develop`;
- the evidence is the preview run (`- Preview: <run> (sha <7>)`), and "If it goes wrong" says how to stop a bad build;
- in a repo that existed before the factory, "What ships" lists every file of the user's that the release changes, since
  merging also publishes those to whatever site `main` serves.

## For a browser extension

There is no staging, no production and nothing to roll back, so five parts differ:

- the Gate 2 line says that merging publishes the version as a zip on GitHub, and that browsers don't update by themselves;
- the short list at the top says that no check opened the live site, how the user can try this build on it before merging, and that everyone installs
  it by hand;
- the evidence is `- Preview: built from \`develop\` and run in Chromium (sha <7>)`;
- "Risks and how they're handled" lists the sites and permissions that the previous release didn't have, or says that there are none. If
  the settings of either can't be read, there is no dossier;
- "If it goes wrong" says how to install the version before by hand.

## The format check

`node "${CLAUDE_PLUGIN_ROOT}/scripts/dossier.mjs" --check <file>` passes when:

- the first line is `**Merging this PR is Gate 2.** It deploys v<x.y.z> to production.`
  or, for a mobile product, `… It sends v<x.y.z> to testers on <stores>.`, or, for an extension, `… It publishes v<x.y.z> as a zip on GitHub.`;
- every section heading appears exactly once, in the order above;
- it contains no token, key, Sentry DSN or email address (other than a GitHub noreply one). The
  repo is public.

`dossier.mjs --publish` runs the check itself and refuses to open a PR that fails it, or one for
a Verify result with any blocking finding.

## Refreshing it

Run `dossier.mjs --result .factory/verify-result.json --publish` again: it updates the open
release PR's body in place (same PR, same label) instead of opening another. Do it after any
change reaches develop while Gate 2 waits, so the dossier always describes what merging deploys.

# What Operate costs

Operate may use **5% of a week's allowance per live product**. The factory counts the allowance
in agent calls: 630 a week (`ESTIMATES.weeklyAgentCalls` in `scripts/budget.mjs`, a starting estimate
until T52 calibrates it from real runs). So each product's Operate gets **31 agent calls a week**.

| Run                                       | Agent calls                       |
| ----------------------------------------- | --------------------------------- |
| Nothing to do (no release, or a run fired by Operate's own labels) | 1, and it stops at once |
| A quiet daily run (nothing new)           | 1                                 |
| Triage only                               | 2: the run and one `triager`      |
| Triage and two fixes                      | 4: plus two `hotfixer`s           |

A run that fixes can cost up to **8** calls once retries and the hotfixers' own work are counted,
so `operate-log.mjs` keeps that much in reserve. Above **23** calls in the week (31 − 8), runs
switch to **triage only**: they still label and comment, but open no PRs until the week starts
again on Monday (Europe/London).

The week's total lives in the operate-log issue: each run's entry records its calls and the
running total in a hidden marker, and `operate-log.mjs` reads only entries written by the repo
owner's account, so a comment from anyone else can't reset it.

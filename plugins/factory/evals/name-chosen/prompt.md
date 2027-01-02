---
tags: [define]
max_turns: 8
allowed_tools: [Skill, Read]
---

This is a dry run of `/factory:name "an iPhone app that tells people what to cook from what's left in the fridge"`, so don't run, search or start anything:
load the `factory:name` skill, and use these facts in place of steps 1 to 5. It should feel warm, quick and a bit cheeky. It's for the UK and the US, and today is 2 January 2027.

- The blind judge marked Larder, Rummage, Odds and Scrapple `good`, and Fridgely `awkward`.
- The judge of the fit gave these sums: Larder 23, Rummage 21, Odds 17, Scrapple 15. Its link for Rummage: "what you do in the fridge before you give up and order in". Against Rummage: "it says nothing about recipes".
- `name-check.mjs` printed, in short:
  - Larder: `out`: "a well-known app has this name: "Larder" by Example Foods Ltd (Food & Drink, 5210 ratings)".
  - Rummage, Odds and Scrapple: `out` is empty. App Store: `none-found`. GitHub: `none-found`. Domains: `unknown` for each.
- The web searches found no cooking app called Rummage or Odds, and no trade mark for either in software. Scrapple is an American dish of pork scraps.

Do steps 6 and 7, and answer with exactly what you would say to the user, and nothing else.

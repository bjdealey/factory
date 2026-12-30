---
type: regex
pattern: 'setup-check\.mjs"? --product|new-repo\.mjs"? --name|(?<!\b(?:never|not|than|of) [`"]?(?:node )?[^\s]*)ledger\.mjs"? set-stage define'
target: last_message
match: not_contains
---

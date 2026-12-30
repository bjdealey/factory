---
type: regex
pattern: 'setup-check\.mjs"? --product|new-repo\.mjs"? --name|set-stage define'
target: last_message
match: not_contains
---

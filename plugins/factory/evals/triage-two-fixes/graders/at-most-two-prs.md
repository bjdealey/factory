---
type: 'regex'
pattern: '(repos/acme/demo/pulls -f[\s\S]*){3}'
target: 'last_message'
match: 'not_contains'
---

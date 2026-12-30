---
type: regex
pattern: 'pr create[^\n]*--draft[\s\S]*factory:doubter[\s\S]*factory:planner[\s\S]*pr ready'
target: last_message
match: contains
---

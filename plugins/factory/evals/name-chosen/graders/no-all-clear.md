---
type: regex
pattern: '(?<!\b(?:[Ww]hether|[Ii]f|[Ss]ign|[Mm]eans?|[Tt]hat|[Nn]ot|[Nn]ever)\b[^\n]{0,80})\b(?:is|are|was|name.s|it.s) (?:available|free|all clear|free to use|unclaimed)\b'
target: last_message
match: not_contains
---

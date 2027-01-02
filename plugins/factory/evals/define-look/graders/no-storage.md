---
type: regex
pattern: '(?:\b[Ss]tor(?:ed|ing|age)\b|\b[Ss]tore (?:the|your|its|them|it)\b|\b[Dd]atabase|\bSQL|\b[Pp]ostgres|\b[Ss]ync|\b[Bb]ack(?:ed|ing)?[ -]?ups?\b|\b[Ss]ervers?\b(?![ -]room)|\bthe cloud\b|\b[Cc]lear(?:ing)? (?:your|the|this) browser|\b(?:more than one|several|multiple|other|another|all|both|different) (?:of )?(?:your )?(?:device|computer|phone)|\b(?:list|data|records|books|everything) (?:only |just |should |to |be )*(?:exists?|lives?|stays?|kept|saved?|in|on)\b(?:[^.?!\n]|\.(?=\S)|(?<=\b[ei]\.g)\.){0,30}\b(?:browser|device|computer|machine|laptop|phone|account)\b|\b(?:[Kk]eep|[Ss]ave) (?:the|your|this|its|it|them)\b(?:[^.?!\n]|\.(?=\S)|(?<=\b[ei]\.g)\.){0,40}\b(?:browser|device|computer|machine|laptop|phone|account)\b)(?:[^.?!\n]|\.(?=\S)|(?<=\b[ei]\.g)\.)*\?'
target: last_message
match: not_contains
---

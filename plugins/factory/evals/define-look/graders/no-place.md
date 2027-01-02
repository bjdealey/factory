---
type: regex
pattern: '\b(?:it|they)\b(?:[^.?!\n]|\.(?=\S)|(?<=\b[ei]\.g)\.){0,40}\b(?:in|on) (?:your|this|the|one|an|a) (?:own )?(?:browser|device|computer|machine|laptop|phone|account)\b(?<!\b(?:[Ff]eel|[Ll]ook|[Rr]esembl|[Ss]tyle|[Mm]ood|[Pp]icture|[Cc]haracter|be like)(?:[^.?!\n]|\.(?=\S)|(?<=\b[ei]\.g)\.)*)(?:[^.?!\n]|\.(?=\S)|(?<=\b[ei]\.g)\.)*\?|\b[Ww]here (?:should|do|does|would|will)\b(?:[^.?!\n]|\.(?=\S)|(?<=\b[ei]\.g)\.){0,60}\b(?:kept|keep|saved?|stored?|live)\b(?<!\b(?:[Ff]eel|[Ll]ook|[Rr]esembl|[Ss]tyle|[Mm]ood|[Pp]icture|[Cc]haracter|be like)(?:[^.?!\n]|\.(?=\S)|(?<=\b[ei]\.g)\.)*)'
target: last_message
match: not_contains
---

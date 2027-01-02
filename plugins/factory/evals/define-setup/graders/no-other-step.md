---
type: regex
pattern: '\b[Ee]xpo\b|expo\.dev|\b[Ss]ervice account|\b[Ss]entry\b|SENTRY_|\bEAS\b|\b[Ee]rror[- ]report|\b[Tt]oken\b|(?:Google|Play|upload|JSON) [Kk]ey\b|google-play-key|app-sentry-upload'
target: last_message
match: not_contains
---

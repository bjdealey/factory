# Risk rubric

Every task issue gets exactly one risk label. Build uses it to choose the review panel, and the
budget estimate uses it to count agent calls, so apply it the same way every time.

**Take the highest level that applies.** One high-risk file makes the whole issue high.

| Risk | The issue touches any of these |
| --- | --- |
| **high** | Auth or sessions (sign-in, tokens, cookies, permissions); payments or money; deleting data, or a database migration; a security boundary (input that reaches a shell, SQL, the file system or HTML; CORS; secrets; uploads); a public API change other code or users rely on; CI, release or deploy files (`.github/workflows/`, `railway.json`, `scripts/release*`) |
| **medium** | A new module or package boundary; an external integration (a third-party API, webhook, email, storage); shared state (a store or context used across screens, a cache, a background job); a change to `packages/shared` that both apps import |
| **low** | UI and copy inside one screen or component; isolated logic covered by its own tests; docs; test-only changes |

## How to decide

1. Read the issue's likely files and acceptance criteria, not just its title.
2. Go down the table from **high**. Stop at the first row that matches.
3. Write the reason in a few words, naming what made it that level: `high: adds the session
   cookie`, `medium: new exporter module`, `low: copy on the empty state`.
4. If two reasonable readings give different levels, pick the higher one and say why.

## Examples

| Issue | Risk | Why |
| --- | --- | --- |
| Sign in with an email link | high | auth and sessions |
| Delete a project and all its screens | high | data deletion |
| Add a `screens` table and its first migration | high | database migration |
| Render user-supplied component code in a preview | high | security boundary: untrusted code reaches the page |
| Rename `/api/v1/screens` fields used by the export CLI | high | public API change |
| Add the release workflow's smoke step | high | release file |
| Export a screen as a zip through the new exporter package | medium | new module |
| Fetch fonts from the Google Fonts API | medium | external integration |
| Undo/redo store shared by the editor and preview | medium | shared state |
| Empty-state copy and illustration on the projects list | low | UI and copy |
| Pure function that sorts components by name, with tests | low | isolated logic with tests |

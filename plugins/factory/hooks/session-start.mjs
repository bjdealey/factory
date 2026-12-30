// @ts-check
// SessionStart hook (SPEC-foundation): puts a short ledger summary into Claude's context.
// Prints nothing outside factory products, makes no network calls, and never fails the
// session: the exit code is always 0.
import { sessionLinesFor } from '../scripts/lib/session.mjs';

try {
  const lines = sessionLinesFor(process.env.CLAUDE_PROJECT_DIR || process.cwd(), process.env);
  if (lines.length > 0) process.stdout.write(`${lines.join('\n')}\n`);
} catch {
  // Never block or disturb a session because of the factory.
}
process.exit(0);

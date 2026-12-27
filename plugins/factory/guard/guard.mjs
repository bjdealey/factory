// @ts-check
// PreToolUse hook that blocks the calls SPEC-guardrails denies (D1–D9). Product repos run a
// pinned copy from .factory/hooks/, registered in .claude/settings.json as
//   node "${CLAUDE_PROJECT_DIR}/.factory/hooks/guard.mjs"
// Exit 0 allows the call. Exit 2 blocks it, and the one stderr line tells Claude what to do
// instead. Each block is appended to .factory/guard.log with secrets redacted.
// There is deliberately no switch to turn this off.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { lookupBudget, prBase, runWorkflow } from './lib/gh-lookup.mjs';
import { redact } from './lib/redact.mjs';
import { currentBranch, factoryDir, ledgerStage } from './lib/repo.mjs';
import { evaluate, looksRisky } from './lib/rules.mjs';

/** @typedef {import('./lib/rules.mjs').Verdict} Verdict */

/**
 * @param {Record<string, unknown>} input
 * @returns {string}
 */
function describeCall(input) {
  const ti = /** @type {Record<string, unknown>} */ (input.tool_input ?? {});
  const pick = ti.command ?? ti.file_path ?? ti.notebook_path ?? ti.path ?? ti.glob;
  let text = typeof pick === 'string' ? pick : '';
  if (!text) {
    try {
      text = JSON.stringify(ti);
    } catch {
      text = '';
    }
  }
  return redact(text).slice(0, 500);
}

/**
 * @param {Record<string, unknown>} input
 * @param {{ rule: string }} verdict
 * @param {string} cwd
 * @param {string} projectDir
 */
function logBlock(input, verdict, cwd, projectDir) {
  try {
    const dir = factoryDir(cwd) ?? join(projectDir, '.factory');
    mkdirSync(dir, { recursive: true });
    const entry = {
      time: process.env.FACTORY_NOW || new Date().toISOString(),
      rule: verdict.rule,
      agent: typeof input.agent_type === 'string' ? input.agent_type : 'main',
      tool: typeof input.tool_name === 'string' ? input.tool_name : '',
      call: describeCall(input),
    };
    appendFileSync(join(dir, 'guard.log'), `${JSON.stringify(entry)}\n`);
  } catch {
    // Logging must never decide the outcome.
  }
}

function main() {
  /** @type {Record<string, unknown>} */
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
    if (!input || typeof input !== 'object') throw new Error('not an object');
  } catch {
    process.stderr.write(
      'blocked: guard: the hook input could not be read — try the call again.\n',
    );
    process.exitCode = 2;
    return;
  }
  const projectDir =
    process.env.CLAUDE_PROJECT_DIR || (typeof input.cwd === 'string' && input.cwd) || process.cwd();
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : projectDir;

  const left = lookupBudget();
  /** @type {Verdict} */
  let verdict;
  try {
    verdict = evaluate(input, {
      cwd,
      home: homedir(),
      branchAt: currentBranch,
      stageAt: ledgerStage,
      prBase: (selector, where) => prBase(selector, { ...where, left }),
      runWorkflow: (runId, where) => runWorkflow(runId, { ...where, left }),
    });
  } catch (err) {
    let call;
    try {
      call = JSON.stringify(input.tool_input ?? {});
    } catch {
      call = '';
    }
    const message = err instanceof Error ? err.message : String(err);
    verdict = looksRisky(call)
      ? {
          allow: false,
          rule: 'fail-closed',
          reason: `the guard hit an internal error (${message}) — run the commands directly, one per line.`,
        }
      : { allow: true };
  }
  if (verdict.allow) return;
  logBlock(input, verdict, cwd, projectDir);
  process.stderr.write(`blocked: ${verdict.rule}: ${verdict.reason}\n`);
  process.exitCode = 2;
}

main();

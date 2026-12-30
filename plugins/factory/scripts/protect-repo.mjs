#!/usr/bin/env node
// @ts-check
// Protects a product repo (SPEC-bootstrap): rulesets for main and develop, a production
// environment deployable only from main, and secret scanning with push protection. Safe to run
// again: it creates what's missing, corrects what differs, then reads everything back.
//
// Run this yourself, in your own terminal. The factory's guard stops Claude changing
// protection (rule D3), so that a mistake or a prompt injection can't loosen it.
import { parseArgs } from 'node:util';
import { GitHubUnavailableError, ghRun } from './lib/gh.mjs';
import { protect, verify } from './lib/protection.mjs';

const USAGE = `usage: node protect-repo.mjs <owner/name> [--require-deploy-approval] [--check]
  --require-deploy-approval  also make you a required reviewer for production deploys
  --check                    only read the settings back; change nothing
exit codes: 0 all protected (⚠️ marks what a cloud session can't read), 1 something isn't, 2 bad usage, 4 GitHub unreachable`;

/** @type {import('./lib/protection.mjs').Api} */
function api(method, endpoint, body) {
  const args = ['api', '-X', method, endpoint, '-H', 'Accept: application/vnd.github+json'];
  let out;
  try {
    out =
      body === undefined
        ? ghRun(args)
        : ghRun([...args, '--input', '-'], { input: JSON.stringify(body) });
  } catch (err) {
    if (method === 'GET' && err instanceof GitHubUnavailableError && /HTTP 404/.test(err.message)) {
      return null;
    }
    throw err;
  }
  return out.trim() ? JSON.parse(out) : null;
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { 'require-deploy-approval': { type: 'boolean' }, check: { type: 'boolean' } },
    });
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n${USAGE}\n`);
    return 2;
  }
  const [repo, ...extra] = parsed.positionals;
  if (!repo || extra.length || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    const data = api('GET', `repos/${repo}`);
    if (!data) {
      process.stderr.write(`no repo ${repo}, or you can't see it\n`);
      return 1;
    }
    if (data.private) {
      process.stdout.write(
        '⚠️  This repo is private: rulesets and environments need GitHub Pro for private repos.\n',
      );
    }
    if (!parsed.values.check) {
      const done = protect(api, repo, {
        requireApproval: parsed.values['require-deploy-approval'] === true,
      });
      for (const line of done) process.stdout.write(`→ ${line}\n`);
      process.stdout.write('\n');
    }
    const checks = verify(api, repo);
    for (const c of checks) {
      process.stdout.write(
        `${c.unread ? '⚠️ ' : c.ok ? '✅' : '❌'} ${c.id}${c.note ? ` — ${c.note}` : ''}\n`,
      );
    }
    const ok = checks.every((c) => c.ok);
    const unread = checks.some((c) => c.unread) ? ', as far as a cloud session can tell' : '';
    process.stdout.write(
      ok ? `\n${repo} is protected${unread}.\n` : `\n${repo} is not fully protected.\n`,
    );
    return ok ? 0 : 1;
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n`);
    return err instanceof GitHubUnavailableError ? 4 : 1;
  }
}

process.exitCode = main(process.argv.slice(2));

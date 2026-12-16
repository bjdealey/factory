#!/usr/bin/env node
// @ts-check
// Adds Operate's files to a product repo made before they existed (setup step operate-files):
// TRIAGE.md and operate-log.mjs in .factory/operate/, the triager and hotfixer agents, and the
// Sentry poller. It renders templates/operate with the product's own values from
// .factory/product.json, and never overwrites: a file that's already there is kept and listed.
//
// The guard protects some of these files (the poller's workflow), so you run this, not Claude.
// The files reach main, where the cloud tasks read them, through a PR and the next release.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { TEMPLATES_DIR, TemplateError, planRender, templateValues } from './lib/templates.mjs';

const USAGE = `usage: node add-operate.mjs [--dir <product repo>] [--dry-run]
  Adds Operate's files to a product repo made before them. Never overwrites a file.
exit codes: 0 done (or nothing to add), 1 not a factory product repo, 2 bad usage`;

/**
 * @typedef {object} Added
 * @property {string[]} added  files written (or, with dryRun, that would be)
 * @property {string[]} same   already there, as the template would write them
 * @property {string[]} kept   already there and different: left alone
 * @property {string[]} warnings
 */

export class NotAProduct extends Error {}

/**
 * @param {string} dir  the product repo
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Added}
 */
export function addOperate(dir, { dryRun = false } = {}) {
  const productFile = join(dir, '.factory', 'product.json');
  if (!existsSync(productFile)) {
    throw new NotAProduct(`${dir} isn't a factory product repo: it has no .factory/product.json`);
  }
  const product = JSON.parse(readFileSync(productFile, 'utf8'));
  const values = templateValues(product);
  const plan = planRender([join(TEMPLATES_DIR, 'operate')], dir, values, { overwrite: true });
  /** @type {Added} */
  const result = { added: [], same: [], kept: [], warnings: [] };
  for (const [file, contents] of plan) {
    const target = join(dir, ...file.split('/'));
    if (existsSync(target)) {
      const same = Buffer.from(contents).equals(readFileSync(target));
      (same ? result.same : result.kept).push(file);
      continue;
    }
    if (!dryRun) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, contents);
    }
    result.added.push(file);
  }
  if (!existsSync(join(dir, '.factory', 'hooks', 'lib', 'redact.mjs'))) {
    result.warnings.push(
      "the guard isn't installed (.factory/hooks/lib/redact.mjs): the Sentry poller writes nothing without it",
    );
  }
  const gitignore = join(dir, '.gitignore');
  const ignored = existsSync(gitignore) ? readFileSync(gitignore, 'utf8') : '';
  if (/^\.factory\/\*?\s*$/m.test(ignored) && !/^!\.factory\/operate\/\s*$/m.test(ignored)) {
    result.warnings.push('.gitignore hides .factory/operate/: add the line !.factory/operate/');
  }
  return result;
}

/** @param {string[]} argv */
export function main(argv = process.argv.slice(2)) {
  /** @type {{ dir?: string, 'dry-run'?: boolean, help?: boolean }} */
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        dir: { type: 'string' },
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n${USAGE}\n`);
    return 2;
  }
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const dir = resolve(values.dir ?? '.');
  try {
    const dryRun = Boolean(values['dry-run']);
    const r = addOperate(dir, { dryRun });
    const lines = [
      ...r.added.map((f) => `${dryRun ? 'would add' : 'added'} ${f}`),
      ...r.same.map((f) => `already there: ${f}`),
      ...r.kept.map((f) => `kept your version of ${f} (it differs from the template)`),
      ...r.warnings.map((w) => `⚠️  ${w}`),
    ];
    if (r.added.length && !dryRun) {
      lines.push(
        '',
        "Next: commit these on a branch and open a PR into develop. They reach main, where Operate's cloud tasks read them, with the next release.",
      );
    } else if (!r.added.length) {
      lines.push('Nothing to add: Operate is already in this repo.');
    }
    process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  } catch (err) {
    if (err instanceof NotAProduct || err instanceof TemplateError) {
      process.stderr.write(`add-operate: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}

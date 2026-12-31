#!/usr/bin/env node
// @ts-check
// Adds Operate's files to a product repo made before they existed (setup step operate-files):
// TRIAGE.md and operate-log.mjs in .factory/operate/, the triager and hotfixer agents, and, but
// for an extension, the Sentry poller. It renders templates/operate with the product's own values from
// .factory/product.json, and never overwrites: a file that's already there is kept and listed.
// With --update it replaces the files that differ from this plugin's templates, so a live
// product picks up a newer Operate; doctor says when they're behind.
//
// The guard protects some of these files (the poller's workflow), so you run this, not Claude.
// The files reach main, where the cloud tasks read them, through a PR and the next release.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PRODUCT_FILE, ProductError, readProduct } from './lib/product.mjs';
import { TemplateError, operateSources, planRender, templateValues } from './lib/templates.mjs';

const USAGE = `usage: node add-operate.mjs [--dir <product repo>] [--update] [--dry-run]
  Adds Operate's files to a product repo made before them. Never overwrites a file, unless
  --update: then the files that differ from this plugin's templates are replaced too.
exit codes: 0 done (or nothing to add), 1 not a factory product repo, 2 bad usage`;

/**
 * @typedef {object} Added
 * @property {string[]} added  files written (or, with dryRun, that would be)
 * @property {string[]} same   already there, as the template would write them
 * @property {string[]} updated already there and different: replaced (only with update)
 * @property {string[]} kept   already there and different: left alone (without update)
 * @property {string[]} warnings
 */

export class NotAProduct extends Error {}

/** Line endings don't count: a checkout may have turned LF into CRLF. @param {Buffer | string} b */
const text = (b) => b.toString().replace(/\r\n/g, '\n');

/**
 * @param {string} dir  the product repo
 * @param {{ dryRun?: boolean, update?: boolean }} [options]
 * @returns {Added}
 */
export function addOperate(dir, { dryRun = false, update = false } = {}) {
  const product = readProduct(dir);
  if (!product) {
    throw new NotAProduct(`${dir} isn't a factory product repo: it has no ${PRODUCT_FILE}`);
  }
  const values = templateValues(product);
  const plan = planRender(operateSources(product.platforms ?? []), dir, values, {
    overwrite: true,
  });
  /** @type {Added} */
  const result = { added: [], same: [], updated: [], kept: [], warnings: [] };
  for (const [file, contents] of plan) {
    const target = join(dir, ...file.split('/'));
    const exists = existsSync(target);
    if (exists && text(readFileSync(target)) === text(contents)) {
      result.same.push(file);
      continue;
    }
    if (exists && !update) {
      result.kept.push(file);
      continue;
    }
    if (!dryRun) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, contents);
    }
    (exists ? result.updated : result.added).push(file);
  }
  // An extension has no poller.
  const polls = !product.platforms?.includes('extension');
  if (polls && !existsSync(join(dir, '.factory', 'hooks', 'lib', 'redact.mjs'))) {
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

/**
 * Which of a product's Operate files are missing or differ from this plugin's templates. Null
 * when the folder isn't a product repo or has no Operate yet (add-operate's first run is a
 * setup step, not an update). Throws ProductError when the product's settings can't be used.
 * @param {string} dir
 * @returns {{ behind: string[] } | null}
 */
export function operateStatus(dir) {
  if (!existsSync(join(dir, '.factory', 'operate', 'TRIAGE.md'))) return null;
  try {
    const r = addOperate(dir, { dryRun: true, update: true });
    return { behind: [...r.updated, ...r.added].sort() };
  } catch (err) {
    if (err instanceof NotAProduct || err instanceof TemplateError) return null;
    throw err;
  }
}

/** @param {string[]} argv */
export function main(argv = process.argv.slice(2)) {
  /** @type {{ dir?: string, update?: boolean, 'dry-run'?: boolean, help?: boolean }} */
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        dir: { type: 'string' },
        update: { type: 'boolean' },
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
    const r = addOperate(dir, { dryRun, update: Boolean(values.update) });
    const lines = [
      ...r.added.map((f) => `${dryRun ? 'would add' : 'added'} ${f}`),
      ...r.updated.map((f) => `${dryRun ? 'would update' : 'updated'} ${f}`),
      ...r.same.map((f) => `already there: ${f}`),
      ...r.kept.map(
        (f) => `kept your version of ${f} (it differs from the template: --update replaces it)`,
      ),
      ...r.warnings.map((w) => `⚠️  ${w}`),
    ];
    const changed = r.added.length + r.updated.length;
    if (changed && !dryRun) {
      lines.push(
        '',
        "Next: review the diff, commit it on a branch and open a PR into develop. The files reach main, where Operate's cloud tasks read them, with the next release.",
      );
    } else if (!changed && !r.kept.length) {
      lines.push("Nothing to do: this repo's Operate files match the plugin's.");
    }
    process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  } catch (err) {
    if (err instanceof NotAProduct || err instanceof TemplateError || err instanceof ProductError) {
      process.stderr.write(`add-operate: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}

#!/usr/bin/env node
// @ts-check
// Adds the factory to a repo that has code already (spec/interfaces.md, "scripts/adopt-repo.mjs").
// It finds everything that stands in the way before it changes anything, and names all of it at once.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ADOPT_BRANCH,
  branchExtension,
  commitAdoption,
  gitIn,
  ignoreIntent,
  lookAt,
  planAdoption,
} from './lib/adopt.mjs';
import { finishAdoption } from './lib/adopt-finish.mjs';
import { openAdoption } from './lib/adopt-pr.mjs';
import { GitHubUnavailableError } from './lib/gh.mjs';
import { factoryRepo, pluginVersion } from './lib/plugin.mjs';
import {
  PRODUCT_FILE,
  ProductError,
  extensionSettings,
  mobileSettings,
  newExtensionKey,
  platformProblem,
} from './lib/product.mjs';
import { TemplateError, templateValues } from './lib/templates.mjs';

const USAGE = `usage: node adopt-repo.mjs --platforms <web|web,api|mobile|extension> --title "<title>" --description "<text>"
                           --intent <file> [--check]
                           mobile also needs: --app-id <com.example.name> --stores <ios,android>
                           extension also needs: --sites <https://www.example.com/*,…>, and takes
                           --permissions <alarms,notifications>. Its repo may have only a README and a licence
       node adopt-repo.mjs --finish
Run it in the repo to convert.
  --check  only say what stands in the way, or what would change
  --finish after you merged the PR: check that nothing was lost, then make develop, the labels and the ledger
exit codes: 0 done, 1 refused and nothing changed (each problem has its fix), 2 bad usage,
            4 GitHub couldn't be read, or refused the push or the PR: run it again to go on from there`;

/** @param {object} result */
const print = (result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
/** @param {string | undefined} text */
const list = (text) =>
  (text ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

/** @param {string} message */
const usage = (message) => {
  process.stderr.write(`${message ? `${message}\n` : ''}${USAGE}\n`);
  return 2;
};

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        ...{ platforms: { type: 'string' }, title: { type: 'string' } },
        ...{ description: { type: 'string' }, intent: { type: 'string' } },
        ...{ 'app-id': { type: 'string' }, stores: { type: 'string' }, check: { type: 'boolean' } },
        ...{ sites: { type: 'string' }, permissions: { type: 'string' } },
        finish: { type: 'boolean' },
      },
    }));
  } catch (err) {
    return usage(err instanceof Error ? err.message : String(err));
  }
  if (values.finish)
    return Object.keys(values).length > 1 ? usage('--finish goes alone') : finish();
  const platforms = list(values.platforms);
  if (!platforms.length || !values.title || !values.description || !values.intent) return usage('');
  const isMobile = platforms.includes('mobile');
  if (!isMobile && (values['app-id'] !== undefined || values.stores !== undefined))
    return usage('--app-id and --stores are only for mobile');
  const isExtension = platforms.includes('extension');
  if (!isExtension && (values.sites !== undefined || values.permissions !== undefined))
    return usage('--sites and --permissions are only for an extension');

  const env = process.env;
  let intent;
  try {
    intent = readFileSync(values.intent, 'utf8');
  } catch (err) {
    return usage(`the intent file can't be read: ${/** @type {Error} */ (err).message}`);
  }
  if (!intent.trim()) return usage('the intent file is empty');
  /** @type {string | undefined} */
  let branch;
  try {
    const mobile = isMobile ? mobileSettings(values['app-id'], list(values.stores)) : undefined;
    const extension = isExtension
      ? extensionSettings(list(values.sites), list(values.permissions), newExtensionKey())
      : undefined;
    const { repo, problems } = lookAt(process.cwd(), {
      ...{ intent: fromRoot(values.intent), env },
    });
    // The extension's ID comes from its key, so a second run keeps the first one's.
    const before = extension && repo ? branchExtension(repo, env) : null;
    if (extension && before) {
      extension.key = before.key;
      const access = (/** @type {typeof before} */ { sites, permissions }) =>
        [[...sites].sort(), [...permissions].sort()].flat().join(', ');
      // That branch isn't made again, so it would go on with access that nobody asked for just now.
      if ((repo?.started || repo?.kept) && access(before) !== access(extension))
        problems.push({
          problem: `the branch ${ADOPT_BRANCH} has other sites or permissions than these: ${access(before)}`,
          fix: `run it with those, or change ${PRODUCT_FILE} on that branch, or delete the branch to start again`,
        });
    }
    const [owner, name] = (repo?.name ?? 'owner/product').split('/');
    const product = templateValues({
      ...{ name: productName(name), title: values.title, description: values.description },
      ...{ owner, factoryRepo: factoryRepo(), mobile },
    });
    // The repo keeps its own name on GitHub, whatever the product's is.
    product.repo = `${owner}/${name}`;
    const { title, description } = product;
    const adoption =
      repo?.base &&
      planAdoption(repo, {
        ...{ platforms, values: product, intent },
        settings: {
          ...{ name: product.name, title, owner, repo: product.repo, description },
          ...{ factoryRepo: product.factoryRepo, platforms, mobile, extension },
          factoryVersion: pluginVersion(),
          createdAt: env.FACTORY_NOW ?? new Date().toISOString(),
        },
      });
    if (adoption) problems.push(...adoption.problems);
    // With no code to plan for, the platforms are still wrong.
    else {
      const problem = platformProblem(platforms);
      if (problem)
        problems.push({ problem, fix: 'choose web, or web and api, or mobile, or extension' });
    }
    if (!adoption || problems.length) {
      print({ ok: false, problems });
      return 1;
    }
    const { added, merged, existing, live } = adoption;
    const plan = { added, merged, existing, live };
    if (values.check) {
      print({ ok: true, ...plan });
      return 0;
    }
    // One that GitHub has already is the owner's to change now, so it isn't made again.
    if (!repo.started && !repo.kept) {
      const made = commitAdoption(repo, adoption, { platforms, env });
      if (made.problems.length) {
        print({ ok: false, problems: made.problems });
        return 1;
      }
    }
    ignoreIntent(repo.root, env);
    branch = ADOPT_BRANCH;
    const pr = openAdoption(repo, adoption, { title, env });
    print({ ok: true, branch, pr, ...plan });
    return 0;
  } catch (err) {
    if (err instanceof ProductError || err instanceof TemplateError) return usage(err.message);
    if (!(err instanceof GitHubUnavailableError)) throw err;
    print({ ok: false, error: err.message, branch });
    return 4;
  }
}

/** @returns {number} */
function finish() {
  try {
    const { problems, done } = finishAdoption(process.cwd());
    print(done ? { ok: true, ...done } : { ok: false, problems });
    return done ? 0 : 1;
  } catch (err) {
    if (!(err instanceof GitHubUnavailableError)) throw err;
    print({ ok: false, error: err.message });
    return 4;
  }
}

/** The product's name: the repo's, as the templates take it. @param {string} name */
const productName = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100) || 'product';

/** A path as git writes it, from the repo's root. @param {string} file */
function fromRoot(file) {
  const top = gitIn(process.cwd(), ['rev-parse', '--show-toplevel']).out.trim();
  if (!top) return undefined;
  // The native one also makes Windows' short names, such as RUNNER~1, whole.
  const { native } = realpathSync;
  const path = relative(native(top), native(resolve(file)));
  return isAbsolute(path) || path.startsWith('..') ? undefined : path.split(sep).join('/');
}

process.exitCode = main(process.argv.slice(2));

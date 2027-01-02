#!/usr/bin/env node
// @ts-check
// /factory:setup and the per-product checklist (SPEC-bootstrap). Read-only: prints ✅ / ❌ for
// each step and, for each ❌, the one thing to do. `--confirm <id>` records a step that can't be
// checked read-only (such as installing the Claude GitHub App) in ~/.factory/setup.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  allDone,
  allSteps,
  browserText,
  checkStep,
  confirmCommand,
  defaultExec,
  formatForBrowser,
  formatNext,
  formatResults,
  nextStep,
  railwayProject,
  selectSteps,
} from './lib/checklist.mjs';
import { usesRest } from './lib/gh-rest.mjs';
import { PLUGIN_ROOT } from './lib/plugin.mjs';

const USAGE = `usage: node setup-check.mjs [--platforms web,api|mobile|extension] [--json]
       node setup-check.mjs --product <owner/name> [--platforms web,api|mobile|extension] [--stores ios,android] [--json]
       node setup-check.mjs --confirm <step-id> [--product <owner/name>]
  (a product step's confirmation counts for that product only, so it needs --product)
It needs your own computer. In a cloud session it checks nothing: with --product it lists the steps
  and how to do each in a browser, and otherwise it says that it needs a computer.
The list ends with the next step: the first that isn't done and whose needs are. In the JSON it's
  next, or null when there's nothing to do; nextNote then says what is still to finish, if anything.
exit codes: 0 all done, 1 something to do, 2 bad usage`;

/** Where confirmations live: FACTORY_HOME (tests) or ~/.factory. */
const stateFile = () => join(process.env.FACTORY_HOME || join(homedir(), '.factory'), 'setup.json');

/**
 * Machine steps are confirmed once per machine; product steps once per product.
 * @param {string} id
 * @param {string} [product]
 */
const confirmKey = (id, product) => (product ? `${id}@${product}` : id);

/** @returns {{ confirmed: Record<string, string> }} */
function readState() {
  try {
    const state = JSON.parse(readFileSync(stateFile(), 'utf8'));
    return {
      confirmed: state?.confirmed && typeof state.confirmed === 'object' ? state.confirmed : {},
    };
  } catch {
    return { confirmed: {} };
  }
}

/**
 * The next step as the JSON gives it.
 * @param {import('./lib/checklist.mjs').Result} result
 * @param {{ browser?: boolean, product?: string, pluginRoot?: string }} options
 *   browser: for someone who has only a browser, where nothing was checked
 */
const nextJson = (result, { browser = false, ...shown }) => ({
  id: result.step.id,
  who: result.step.who,
  state: browser ? 'unchecked' : result.state,
  note: result.note ?? null,
  ...nextWork(result.step, browser),
  confirm: browser ? null : confirmCommand(result, shown),
});

/** @param {import('./lib/checklist.mjs').Step} step @param {boolean} browser */
const nextWork = (step, browser) => ({
  do: browser ? browserText(step) : step.do,
  command: browser && (step.browser || step.who !== 'you') ? null : (step.command ?? null),
  link: step.link ?? null,
  see: step.see ?? null,
});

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
        product: { type: 'string' },
        platforms: { type: 'string' },
        stores: { type: 'string' },
        confirm: { type: 'string' },
        json: { type: 'boolean' },
      },
    }));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n${USAGE}\n`);
    return 2;
  }
  const cloud = usesRest(process.env);
  // Only a product's list is of use there: its steps are done on the web, or once on a computer.
  if (cloud && (values.product === undefined || values.confirm)) {
    const detail =
      "This checklist needs your own computer: it checks the tools and sign-ins there, which a cloud session doesn't have. Nothing was checked or changed. Run it in Claude Code on your computer.";
    process.stdout.write(
      values.json
        ? `${JSON.stringify({ done: false, cloud: true, detail, steps: [], next: null, nextNote: detail })}\n`
        : `${detail}\n`,
    );
    return 1;
  }
  const steps = allSteps();
  const product = values.product;
  if (product !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(product)) {
    process.stderr.write(`--product must be owner/name\n${USAGE}\n`);
    return 2;
  }

  if (values.confirm) {
    const step = steps.find((s) => s.id === values.confirm);
    if (!step || step.verify) {
      process.stderr.write(`"${values.confirm}" isn't a step that needs confirming\n`);
      return 2;
    }
    if ((step.scope === 'product') !== (product !== undefined)) {
      process.stderr.write(
        step.scope === 'product'
          ? `"${step.id}" is done per product: add --product <owner/name>\n`
          : `"${step.id}" is a machine step: leave out --product\n`,
      );
      return 2;
    }
    const state = readState();
    state.confirmed[confirmKey(step.id, product)] =
      process.env.FACTORY_NOW || new Date().toISOString();
    mkdirSync(dirname(stateFile()), { recursive: true });
    writeFileSync(stateFile(), `${JSON.stringify(state, null, 2)}\n`);
    process.stdout.write(`✅ ${step.id} confirmed${product ? ` for ${product}` : ''}\n`);
    return 0;
  }

  const list = (/** @type {string | undefined} */ text) =>
    text ? text.split(',').map((p) => p.trim()) : undefined;
  const platforms = list(values.platforms);
  const stores = list(values.stores);
  if (stores?.some((s) => !['ios', 'android'].includes(s))) {
    process.stderr.write(`--stores takes ios, android or both\n${USAGE}\n`);
    return 2;
  }
  const exec = defaultExec();
  const name = product?.split('/')[1] ?? '';
  const pluginRoot = PLUGIN_ROOT.replace(/\\/g, '/').replace(/\/$/, '');
  const shown = { pluginRoot, ...(product ? { product } : {}) };
  const project =
    product && !cloud && (platforms ?? ['web']).includes('web')
      ? railwayProject(name, exec)
      : undefined;
  const selected = selectSteps(steps, {
    scope: product ? 'product' : 'machine',
    ...(platforms ? { platforms } : {}),
    ...(stores ? { stores } : {}),
    values: {
      repo: product ?? '',
      name,
      pluginRoot,
      ...(project ? { railwayProject: project } : {}),
    },
  });
  if (cloud) {
    const { next } = nextStep(selected.map((step) => ({ step, state: 'missing' })));
    const nextNote =
      'Nothing was checked, so this is always the first step, done or not. If it is done, go on down the list.';
    const detail =
      "None of these steps was checked, and nothing was changed: a cloud session can't see your accounts or a repo's secrets. Do each one that isn't done yet.";
    process.stdout.write(
      values.json
        ? `${JSON.stringify({ done: false, cloud: true, detail, steps: selected.map((s) => ({ id: s.id, who: s.who, state: 'unchecked', note: null, how: browserText(s), command: s.who === 'you' && !s.browser ? (s.command ?? null) : null, link: s.link ?? null, see: s.see ?? null })), next: next && nextJson(next, { browser: true }), nextNote }, null, 2)}\n`
        : `Setup for ${product}\n${detail}\n\n${formatForBrowser(selected)}\n${next ? `\n${nextNote}\n${formatNext(next, { browser: true })}\n` : ''}`,
    );
    return 1;
  }
  const state = readState();
  // Only this product's confirmations (or only machine ones), under their plain step ids.
  /** @type {Record<string, string>} */
  const confirmed = {};
  for (const step of selected) {
    const at = state.confirmed[confirmKey(step.id, product)];
    if (at) confirmed[step.id] = at;
  }
  const results = selected.map((step) => checkStep(step, { exec, confirmed }));
  const done = allDone(results);
  const { next, note: nextNote } = nextStep(results);

  if (values.json) {
    const out = results.map((r) => ({
      id: r.step.id,
      who: r.step.who,
      state: r.state,
      note: r.note ?? null,
    }));
    process.stdout.write(
      `${JSON.stringify({ done, steps: out, next: next && nextJson(next, shown), nextNote }, null, 2)}\n`,
    );
  } else {
    const title = product ? `Setup for ${product}` : 'Setup for this machine';
    process.stdout.write(`${title}\n\n${formatResults(results, shown)}\n\n`);
    const waiting = results.some((r) => r.state === 'pending')
      ? ' The ⏳ steps finish by themselves.'
      : '';
    process.stdout.write(
      done
        ? `Result: all done.${waiting}\n`
        : `Result: not done yet. ${next ? `Do the step below${next.state === 'confirm' ? ' and confirm it' : ''}, then run this again.` : nextNote}\n`,
    );
    if (next) process.stdout.write(`\n${formatNext(next, shown)}\n`);
  }
  return done ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));

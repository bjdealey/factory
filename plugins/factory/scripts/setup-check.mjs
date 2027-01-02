#!/usr/bin/env node
// @ts-check
// /factory:setup and the per-product checklist (SPEC-bootstrap). Read-only: prints ✅ / ❌ for
// each step and, for each ❌, the one thing to do. `--confirm <id>` records a step that can't be
// checked read-only (such as installing the Claude GitHub App) in ~/.factory/setup.json.
// `--record <slug>` writes how far each step that a release needs is, to the product's own
// spec/cycles/<slug>/setup.json, and to nothing else.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  waitingCommand,
} from './lib/checklist.mjs';
import { isSlug, specBranch } from './lib/cycle.mjs';
import { usesRest } from './lib/gh-rest.mjs';
import { LockTimeoutError, withLock } from './lib/lock.mjs';
import { PLUGIN_ROOT } from './lib/plugin.mjs';
import { PLATFORMS, PRODUCT_FILE, ProductError, readProduct } from './lib/product.mjs';
import {
  RefusedError,
  SetupRecordError,
  makeRecord,
  readRecord,
  releaseSteps,
  setupPath,
  writeRecord,
} from './lib/setup-record.mjs';

const USAGE = `usage: node setup-check.mjs [--platforms web,api|mobile|extension] [--json]
       node setup-check.mjs --product <owner/name> [--platforms web,api|mobile|extension] [--stores ios,android] [--json]
       node setup-check.mjs --confirm <step-id> [--product <owner/name>]
       node setup-check.mjs --product <owner/name> --platforms <platforms> --record <slug> [--confirm <step-id> | --waiting <step-id>] [--json]
  (a product step's confirmation counts for that product only, so it needs --product)
  --record   in the product's folder: checks the steps that a release needs, and writes how far each
             is to spec/cycles/<slug>/setup.json. An app's stores come from .factory/product.json.
             It works in a cloud session too, where nothing is checked: each step is confirmed, and one
             that a computer checked before stays so.
  --confirm  with --record: the owner says that this step is done. Not for one that a command checks here
  --waiting  with --record: the owner did their part, and someone else, such as Apple, must act now
It needs your own computer. In a cloud session it checks nothing: with --product it lists the steps
  and how to do each in a browser, and otherwise it says that it needs a computer.
The list ends with the next step: the first that isn't done and whose needs are. In the JSON it's
  next, or null when there's nothing to do; nextNote then says what is still to finish, if anything.
exit codes: 0 all done (with --record, steps may still wait for someone else), 1 something to do,
  2 bad usage, or --confirm or --waiting for a step that can't have it, 4 with --record: the record or
  the product's settings can't be read, or another run is writing it, and nothing was written`;

const PRODUCT = /^[\w.-]+\/[\w.-]+$/;
const STORES = ['ios', 'android'];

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
 * @param {{ browser?: boolean } & import('./lib/checklist.mjs').Shown} options
 *   browser: for someone who has only a browser, where nothing was checked
 */
const nextJson = (result, { browser = false, ...shown }) => ({
  id: result.step.id,
  who: result.step.who,
  state: browser ? 'unchecked' : result.state,
  note: result.note ?? null,
  ...nextWork(result.step, browser),
  confirm: browser && !shown.record ? null : confirmCommand(result, shown),
  ...(shown.record ? { waiting: waitingCommand(result, shown) } : {}),
});

/** @param {import('./lib/checklist.mjs').Step} step @param {boolean} browser */
const nextWork = (step, browser) => ({
  do: browser ? browserText(step) : step.do,
  command: browser && (step.browser || step.who !== 'you') ? null : (step.command ?? null),
  link: step.link ?? null,
  see: step.see ?? null,
});

/** The folder with the repo that this one is in. */
function repoFolder() {
  let at = process.cwd();
  while (!existsSync(join(at, '.git')) && dirname(at) !== at) at = dirname(at);
  return existsSync(join(at, '.git')) ? at : null;
}

const pluginFolder = () => PLUGIN_ROOT.replace(/\\/g, '/').replace(/\/$/, '');

/**
 * `--record`: writes the cycle's setup.json, and says what to do next.
 * @param {{ product: string, slug: string, platforms: string[], stores?: string[], confirm?: string, waiting?: string, json?: boolean, cloud: boolean }} input
 * @returns {number}
 */
function record({ product, slug, platforms, stores, confirm, waiting, json, cloud }) {
  const fail = (/** @type {number} */ code, /** @type {string} */ detail) => {
    if (json) process.stdout.write(`${JSON.stringify({ done: false, detail, next: null })}\n`);
    else process.stderr.write(`${detail}\n`);
    return code;
  };
  const root = repoFolder();
  if (!root) return fail(2, "this isn't in a git repo: run it in the product's folder");
  const path = setupPath(slug);
  const file = join(root, path);
  const name = product.split('/')[1];
  const pluginRoot = pluginFolder();
  const shown = { product, pluginRoot, record: { slug, platforms } };
  try {
    const settings = readProduct(root);
    if (settings && `${settings.owner}/${settings.name}`.toLowerCase() !== product.toLowerCase())
      return fail(2, `this folder is another product's, not ${product}'s: run it in that one`);
    if (!settings?.platforms && platforms.some((p) => ['mobile', 'extension'].includes(p)))
      return fail(
        2,
        `${PRODUCT_FILE} doesn't say what ${product} is, and every app and extension of the factory has it there: run this on the spec PR's branch`,
      );
    const exec = defaultExec();
    const project = !cloud && platforms.includes('web') ? railwayProject(name, exec) : undefined;
    const all = allSteps();
    const pick = (/** @type {string[]} */ on, /** @type {string[] | undefined} */ sold) =>
      selectSteps(all, {
        scope: 'product',
        platforms: on,
        ...(sold ? { stores: sold } : {}),
        values: {
          ...{ repo: product, name, pluginRoot, branch: specBranch(slug) },
          ...(project ? { railwayProject: project } : {}),
        },
      });
    const steps = pick(platforms, settings?.mobile?.stores ?? stores);
    // The record must have every step of this product, so what it is isn't left to the command.
    const ids = (/** @type {typeof steps} */ list) => releaseSteps(list).map((s) => s.id);
    const asked = ids(pick(platforms, stores ?? settings?.mobile?.stores));
    const needed = ids(pick(settings?.platforms ?? platforms, settings?.mobile?.stores ?? stores));
    if (asked.join() !== needed.join())
      return fail(
        2,
        `--platforms or --stores isn't what .factory/product.json says ${product} is: ${settings?.platforms?.join(',')}${settings?.mobile ? ` for ${settings.mobile.stores.join(',')}` : ''}`,
      );

    /** @type {Map<string, import('./lib/checklist.mjs').Result>} */
    const checks = new Map();
    const check = (/** @type {typeof steps[number]} */ step) => {
      const result = checks.get(step.id) ?? checkStep(step, { exec });
      checks.set(step.id, result);
      return { ...result };
    };
    const make = () =>
      makeRecord({
        ...{ steps, settings, check: cloud ? null : check },
        before: existsSync(file) ? readRecord(file, path) : {},
        ...(confirm === undefined ? {} : { confirm }),
        ...(waiting === undefined ? {} : { waiting }),
      });
    // The checks can take longer than a lock is good for. So they run first, and only the record is
    // read again and written under it.
    make();
    mkdirSync(join(root, '.factory'), { recursive: true });
    const made = withLock(join(root, '.factory', 'setup.lock'), () => {
      const now = make();
      writeRecord(file, now.states);
      return now;
    });
    if (!settings?.platforms)
      made.messages.unshift(
        `There's no ${PRODUCT_FILE} that says what ${product} is, so only --platforms says which steps it needs: see that ${platforms.join(',')} is right.`,
      );

    const next = made.next && nextJson(made.next, { browser: cloud, ...shown });
    const waits = made.waiting.map(({ step, waitsFor }) => ({
      ...{ id: step.id, waitsFor, gives: step.gives ?? null },
      // Those that wait as well, and come first.
      after: (step.needs ?? []).filter((id) => made.states[id] === 'waiting'),
      ...{ link: step.link ?? null, see: step.see ?? null },
      // None where a command checks it: the next run there ends the waiting by itself.
      confirm: step.verify && !cloud ? null : confirmCommand({ step, state: 'confirm' }, shown),
    }));
    if (json) {
      const out = made.results.map(({ step, note }) => ({
        ...{ id: step.id, who: step.who, state: made.states[step.id] ?? 'not done' },
        note: note ?? null,
      }));
      process.stdout.write(
        `${JSON.stringify({ done: made.done, cloud, record: path, steps: out, waiting: waits, messages: made.messages, next, nextNote: made.note }, null, 2)}\n`,
      );
      return made.done ? 0 : 1;
    }
    const lines = [`Setup for ${product}, in ${path}`];
    if (cloud)
      lines.push(
        "Nothing was checked: a cloud session can't. Each step is the owner's word, or was checked earlier on a computer.",
      );
    lines.push('');
    for (const { step, note } of made.results) {
      const state = made.states[step.id];
      const mark = { checked: '✅', confirmed: '✅', finishing: '⏳', waiting: '⏳' };
      const why = state === 'checked' || state === 'finishing' ? [state, note] : [note ?? state];
      const said = state
        ? why.filter(Boolean).join(', ')
        : ['not done', note].filter(Boolean).join(', ');
      lines.push(`${state ? mark[state] : '❌'} ${step.id} — ${said}`);
    }
    if (made.messages.length) lines.push('', ...made.messages);
    lines.push('');
    if (!made.done) lines.push(`Result: not done yet.${made.note ? ` ${made.note}` : ''}`);
    else if (waits.length)
      lines.push(
        `Result: nothing is left to do now. Still waiting: ${waits.map((w) => `${w.id} (${w.waitsFor})`).join(', ')}.`,
        'Each ends as below, in this order.',
      );
    else lines.push('Result: all done.');
    for (const w of made.next ? [] : waits) {
      const after = w.after.length ? `, after ${w.after.join(', ')}` : '';
      lines.push('', `${w.id} waits for ${w.waitsFor}${after}`);
      if (w.link) lines.push(`   see: ${w.link}`);
      if (w.see) lines.push(`   when it's done: ${w.see}`);
      lines.push(
        w.confirm ? `   then confirm: ${w.confirm}` : '   then run this again, which checks it',
      );
    }
    if (made.next) lines.push('', formatNext(made.next, { browser: cloud, ...shown }));
    process.stdout.write(`${lines.join('\n')}\n`);
    return made.done ? 0 : 1;
  } catch (err) {
    if (err instanceof RefusedError) return fail(2, err.message);
    if (err instanceof LockTimeoutError)
      return fail(
        4,
        `Another run is writing ${path}: run this again in a moment. Nothing was written`,
      );
    if (err instanceof SetupRecordError || err instanceof ProductError)
      return fail(4, `${err.message}. Nothing was written`);
    throw err;
  }
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  let values;
  let tokens;
  try {
    ({ values, tokens } = parseArgs({
      args: argv,
      tokens: true,
      options: {
        product: { type: 'string' },
        platforms: { type: 'string' },
        stores: { type: 'string' },
        confirm: { type: 'string' },
        record: { type: 'string' },
        waiting: { type: 'string' },
        json: { type: 'boolean' },
      },
    }));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : err}\n${USAGE}\n`);
    return 2;
  }
  const usage = (/** @type {string} */ problem) => {
    process.stderr.write(`${problem}\n${USAGE}\n`);
    return 2;
  };
  // parseArgs would take the last, without a word about the first.
  const given = tokens.flatMap((t) => (t.kind === 'option' ? [t.name] : []));
  const twice = given.find((name, k) => given.indexOf(name) !== k);
  if (twice) return usage(`--${twice} is there twice: give one, and run this again for the other`);
  const list = (/** @type {string | undefined} */ text) =>
    text ? text.split(',').map((p) => p.trim()) : undefined;
  const platforms = list(values.platforms);
  const stores = list(values.stores);
  const cloud = usesRest(process.env);
  if (values.waiting !== undefined && values.record === undefined)
    return usage('--waiting goes with --record');
  if (values.record !== undefined) {
    const { product: whose, record: slug, confirm, waiting, json } = values;
    if (!isSlug(slug)) return usage("--record takes the cycle's name, such as v1");
    if (!whose || !PRODUCT.test(whose) || !platforms)
      return usage('--record needs --product <owner/name> and --platforms');
    if (platforms.some((p) => !PLATFORMS.includes(p)))
      return usage(`--platforms takes ${PLATFORMS.join(', ')}`);
    if (stores?.some((s) => !STORES.includes(s)))
      return usage('--stores takes ios, android or both');
    if (confirm !== undefined && waiting !== undefined)
      return usage('--confirm and --waiting are for one step at a time');
    return record({
      ...{ product: whose, slug, platforms, cloud },
      ...(stores ? { stores } : {}),
      ...(confirm === undefined ? {} : { confirm }),
      ...(waiting === undefined ? {} : { waiting }),
      ...(json ? { json } : {}),
    });
  }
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
  if (product !== undefined && !PRODUCT.test(product)) {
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

  if (stores?.some((s) => !STORES.includes(s))) {
    process.stderr.write(`--stores takes ios, android or both\n${USAGE}\n`);
    return 2;
  }
  const exec = defaultExec();
  const name = product?.split('/')[1] ?? '';
  const pluginRoot = pluginFolder();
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

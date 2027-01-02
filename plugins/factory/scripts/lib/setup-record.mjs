// @ts-check
// Which setup the release needs, and how far each step is: spec/cycles/<slug>/setup.json
// (spec/interfaces.md). Both gates read it, so whatever isn't certain is an error, and never an
// empty list. It holds states only: no output of a command, and no value of anything.
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { nextStep } from './checklist.mjs';
import { isSlug } from './cycle.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { PRODUCT_FILE } from './product.mjs';

/** @typedef {import('./checklist.mjs').Step} Step */
/** @typedef {import('./checklist.mjs').Result} Result */
/**
 * checked: its command passed, on a computer · finishing: it's done by itself later ·
 * confirmed: the owner said so · waiting: someone else must act first
 * @typedef {'checked' | 'finishing' | 'confirmed' | 'waiting'} State
 */
/** @typedef {Record<string, State>} States by step id */
/**
 * missing: there is no file · unreadable: it isn't a record · state: it has a state that there
 * isn't, or that its step can't have · incomplete: it lacks a step that the plugin's list has now ·
 * value: a step is done, but the settings lack the value that it gives
 * @typedef {'missing' | 'unreadable' | 'state' | 'incomplete' | 'value'} Problem
 */
/** @typedef {import('./product.mjs').Product | null} Settings null for a product without a settings file */

/** The fields that steps give, in plain words, and the form without which release.yml refuses them. */
const FIELDS = /** @type {Record<string, { name: string, form: RegExp }>} */ ({
  'mobile.expoProject': {
    name: 'project ID from Expo',
    form: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  },
  'mobile.ascApp': { name: 'number from Apple for the app, called Apple ID', form: /^\d+$/ },
});

const STATES = ['checked', 'finishing', 'confirmed', 'waiting'];

/** The record can't be used. It's never taken for one with nothing in it. */
export class SetupRecordError extends Error {
  /** @param {Problem} problem @param {string} message @param {string[]} [steps] the steps it's about */
  constructor(problem, message, steps = []) {
    super(message);
    this.problem = problem;
    this.steps = steps;
  }
}

/** @param {string} slug */
export function setupPath(slug) {
  if (!isSlug(slug)) throw new Error(`"${slug}" isn't a cycle's name`);
  return `spec/cycles/${slug}/setup.json`;
}

/** The steps that the record is about: those that a release can't do without. @param {Step[]} steps */
export const releaseSteps = (steps) => steps.filter((s) => s.for === 'release' && !s.optional);

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The states in a record's text. This says nothing about which steps it should have: checkRecord does.
 * @param {string | null} text null when there is no file
 * @param {string} path for messages
 * @returns {States}
 */
export function parseRecord(text, path) {
  if (text === null) throw new SetupRecordError('missing', `${path} isn't there`);
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SetupRecordError('unreadable', `${path} can't be read: it isn't JSON`);
  }
  if (!isObject(value) || Object.keys(value).join() !== 'steps' || !isObject(value.steps))
    throw new SetupRecordError('unreadable', `${path} can't be read: it must be { "steps": {…} }`);
  const wrong = Object.entries(value.steps)
    .filter(([, state]) => !STATES.includes(/** @type {string} */ (state)))
    .map(([id]) => id);
  if (wrong.length)
    throw new SetupRecordError(
      'state',
      `${path} has a state that there isn't, for ${wrong.join(', ')}`,
      wrong,
    );
  return /** @type {States} */ (value.steps);
}

/**
 * The states in a record on this computer.
 * @param {string} file @param {string} path for messages
 */
export function readRecord(file, path) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code;
    if (code !== 'ENOENT')
      throw new SetupRecordError('unreadable', `${path} can't be read (${code})`);
    text = null;
  }
  return parseRecord(text, path);
}

/** The step's needs that are waiting. @param {Step} step @param {Partial<States>} states */
const waitingNeeds = (step, states) => (step.needs ?? []).filter((id) => states[id] === 'waiting');

/** Whether a step can have a state at all. @param {Step} step @param {States} states */
function canBe(step, states) {
  switch (states[step.id]) {
    case 'checked':
      return Boolean(step.verify);
    case 'finishing':
      return Boolean(step.verify?.pendingIf);
    case 'waiting':
      return Boolean(step.waitsFor) || waitingNeeds(step, states).length > 0;
    default:
      return true;
  }
}

/**
 * Who a waiting step waits for: its own `waitsFor`, or that of the steps it needs.
 * @param {Step} step @param {Step[]} steps @param {States} states
 * @returns {string}
 */
function waitsForWhom(step, steps, states) {
  const needs = waitingNeeds(step, states).map((id) => steps.find((s) => s.id === id));
  const who = needs.flatMap((s) => (s ? waitsForWhom(s, steps, states).split(' and ') : []));
  return [...new Set(who.length ? who : [step.waitsFor ?? ''])].join(' and ');
}

/**
 * What the settings lack of the value that a step gives, in plain words, or ''.
 * @param {Step} step @param {Settings} settings
 */
export function lacksValue(step, settings) {
  if (!step.gives) return '';
  const { name, form } = FIELDS[step.gives] ?? { name: 'value', form: /\S/ };
  /** @type {unknown} */
  let value = settings;
  for (const key of step.gives.split('.'))
    value = isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  if (typeof value === 'string' && form.test(value)) return '';
  return `${PRODUCT_FILE} has no ${value ? 'right ' : ''}${name} (${step.gives})`;
}

/** @typedef {{ step: Step, waitsFor: string }} Waiting */

/**
 * Checks a record against the plugin's list as it is now, and gives the steps that still wait.
 * Throws SetupRecordError when a step is left out, has a state that it can't have, or is done
 * without the value that it gives.
 * @param {States} states from readRecord or parseRecord
 * @param {Step[]} steps the product's steps, from selectSteps
 * @param {string} path for messages
 * @param {Settings} settings the product's, from where the record is
 * @returns {Waiting[]}
 */
export function checkRecord(states, steps, path, settings) {
  const needed = releaseSteps(steps);
  if (!needed.length) throw new Error('the list of setup steps has none for the release');
  const lacking = needed.filter((s) => !Object.hasOwn(states, s.id)).map((s) => s.id);
  if (lacking.length)
    throw new SetupRecordError(
      'incomplete',
      `${path} lacks ${lacking.join(', ')}, which the release needs`,
      lacking,
    );
  const wrong = needed.filter((s) => !canBe(s, states));
  if (wrong.length)
    throw new SetupRecordError(
      'state',
      `${path} has a state that its step can't have: ${wrong.map((s) => `${s.id} can't be ${states[s.id]}`).join(', ')}`,
      wrong.map((s) => s.id),
    );
  const empty = needed.filter((s) => states[s.id] !== 'waiting' && lacksValue(s, settings));
  if (empty.length)
    throw new SetupRecordError(
      'value',
      `${empty.map((s) => `${s.id} isn't done: ${lacksValue(s, settings)}`).join('. ')}`,
      empty.map((s) => s.id),
    );
  return needed
    .filter((s) => states[s.id] === 'waiting')
    .map((step) => ({ step, waitsFor: waitsForWhom(step, needed, states) }));
}

/** The owner's word can't be recorded for this step. Nothing is written. */
export class RefusedError extends Error {}

/**
 * The record as it is after this run.
 *
 * What a command can tell, only a command tells, wherever it can run: a step that was confirmed in
 * a cloud session and fails its check on a computer is no longer done. What was checked on a computer
 * before is kept only where no command can run, and is checked again on a computer.
 * @param {object} input
 * @param {Step[]} input.steps the product's steps, from selectSteps
 * @param {((step: Step) => Result) | null} input.check null where no command can run
 * @param {States} input.before the record as it was, {} when there was none
 * @param {Settings} input.settings the product's. A step that gives a value is done once it's there
 * @param {string} [input.confirm] the step that the owner says is done
 * @param {string} [input.waiting] the step that the owner did their part of, and that now waits
 * @returns {{ states: States, results: Result[], waiting: Waiting[], next: Result | null, note: string | null, done: boolean, messages: string[] }}
 *   results: those of every step, for the list · note: why there's no next step, while something isn't done
 */
export function makeRecord({ steps, check, before, settings, confirm, waiting }) {
  const needed = releaseSteps(steps);
  if (!needed.length) throw new Error('the list of setup steps has none for the release');
  for (const id of [confirm, waiting])
    if (id !== undefined && !needed.some((s) => s.id === id))
      throw new RefusedError(`"${id}" isn't a step that this product's release needs`);
  if (confirm !== undefined && check && needed.find((s) => s.id === confirm)?.verify)
    throw new RefusedError(
      `"${confirm}" is checked by a command here, so it can't be confirmed: run this without --confirm`,
    );
  if (waiting !== undefined && !needed.find((s) => s.id === waiting)?.waitsFor)
    throw new RefusedError(`"${waiting}" waits for nobody else, so it can't be left waiting`);

  /** @type {Partial<States>} */
  const states = {};
  /** @type {Map<string, Result>} */
  const results = new Map();
  /** @type {string[]} */
  const messages = [];
  const done = (/** @type {string} */ id) => ['checked', 'confirmed'].includes(states[id] ?? '');

  // Needs first, whatever the order of the list: a step can only wait when what it needs does.
  const visit = (/** @type {Step} */ step) => {
    if (results.has(step.id)) return;
    for (const id of step.needs ?? []) {
      const need = needed.find((s) => s.id === id);
      if (need) visit(need);
    }
    const was = Object.hasOwn(before, step.id) ? before[step.id] : undefined;
    const checked = check && step.verify ? check(step) : null;
    const open = (step.needs ?? []).filter((id) => !done(id));
    const said = step.id === confirm || step.id === waiting;
    const held = waitingNeeds(step, states);
    if (said && open.length && !(step.id === waiting && held.length === open.length))
      throw new RefusedError(`"${step.id}" comes after ${open.join(', ')}: do that first`);

    /** @type {State | undefined} */
    let state;
    if (checked?.state === 'ok' || checked?.state === 'warn') state = 'checked';
    else if (checked?.state === 'pending') state = 'finishing';
    else if (step.id === waiting) state = 'waiting';
    else if (!check && was === 'checked' && canBe(step, before)) state = was;
    else if (!checked && (step.id === confirm || was === 'confirmed')) state = 'confirmed';
    else if (!check && was === 'finishing' && canBe(step, before)) state = was;
    else if (held.length) state = 'waiting';
    // One that waited only for what it needs is to be done now. One that waited by itself still does.
    else if (was === 'waiting' && step.waitsFor && !waitingNeeds(step, before).length)
      state = 'waiting';

    if (was === 'confirmed' && checked && !['checked', 'finishing'].includes(state ?? ''))
      messages.push(
        `${step.id} was confirmed, but its check fails here${checked.note ? ` (${checked.note})` : ''}. The check counts, so it's ${state === 'waiting' ? 'waiting' : 'not done'}.`,
      );
    const lacks = state && state !== 'waiting' ? lacksValue(step, settings) : '';
    if (lacks) {
      messages.push(
        `${step.id} isn't done: ${lacks}. Once the owner has given it, Claude writes it there, on the spec PR's branch, and then records the step again.`,
      );
      results.set(step.id, { step, state: step.verify ? 'missing' : 'confirm', note: lacks });
      return;
    }
    if (state) states[step.id] = state;
    results.set(step.id, resultOf(step, state, checked));
  };
  for (const step of needed) visit(step);

  const inOrder = needed.map((s) => /** @type {Result} */ (results.get(s.id)));
  const written = /** @type {States} */ (
    Object.fromEntries(needed.flatMap(({ id }) => (states[id] ? [[id, states[id]]] : [])))
  );
  const undone = needed.filter((s) => !states[s.id]);
  const waits = needed
    .filter((s) => states[s.id] === 'waiting')
    .map((step) => ({ step, waitsFor: waitsForWhom(step, needed, written) }));
  for (const { step, waitsFor } of waits)
    inOrder[needed.indexOf(step)].note = `waiting for ${waitsFor}`;
  const { next, note } = nextStep(inOrder);
  return {
    states: written,
    results: inOrder,
    waiting: waits,
    next,
    note: undone.length ? note : null,
    done: !undone.length,
    messages,
  };
}

/** @param {Step} step @param {State | undefined} state @param {Result | null} checked @returns {Result} */
function resultOf(step, state, checked) {
  if (state === 'waiting') return { step, state: 'pending' };
  if (state === 'confirmed') return { step, state: 'ok', note: 'confirmed' };
  // Only kept from before, where no command can run.
  if (state && !checked)
    return { step, state: state === 'checked' ? 'ok' : 'pending', note: 'earlier on a computer' };
  return checked ?? { step, state: 'confirm' };
}

/** @param {string} file @param {States} states */
export function writeRecord(file, states) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify({ steps: states }, null, 2)}\n`);
}

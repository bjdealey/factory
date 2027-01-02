#!/usr/bin/env node
// @ts-check
// The GitHub command for the factory's agents and skills: the same arguments and output as `gh`,
// also in a cloud session, where most of `gh` is refused. It takes only what's listed below, so
// nothing here merges, releases, deletes or starts a workflow. merge-pr.mjs does Build's merges.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { UnsupportedGhError, ghJson, ghStatus } from './lib/gh.mjs';

const USAGE = `usage: node gh.mjs [--repo <owner/name>] <command>
  pr view | list | diff | checks | create | edit | comment | ready
  issue view | list | create | edit | close | comment
  run view | list | watch
  label list | create factory:<name>
  Takes gh's arguments and prints what gh prints. pr create needs --base develop, or --base main
  with a --head that starts factory/spec or is factory/adopt. pr edit changes title, body and labels of an open PR.
exit codes: gh's own for pr checks and --exit-status, 0 done, 2 not allowed, 4 GitHub failed`;

/** Flags with a value, by their short form (or their own name when they have none). */
/** @typedef {Record<string, string>} Flags */
/** @typedef {{ words?: number, values?: Flags, switches?: Flags }} Allowed */

const READ = { json: 'json', q: 'jq' };
const TEXT = { t: 'title', b: 'body', F: 'body-file' };
const EDIT = { ...TEXT, 'add-label': 'add-label', 'remove-label': 'remove-label' };
const COMMENT = { b: 'body', F: 'body-file' };
const LIST = { ...READ, s: 'state', l: 'label', L: 'limit' };

/** @type {Record<string, Allowed>} */
export const ALLOWED = {
  'pr view': { words: 1, values: READ, switches: { c: 'comments' } },
  'pr list': { values: { ...LIST, B: 'base', H: 'head' } },
  'pr diff': { words: 1, switches: { 'name-only': 'name-only', patch: 'patch' } },
  'pr checks': {
    words: 1,
    values: { ...READ, i: 'interval' },
    switches: { watch: 'watch', 'fail-fast': 'fail-fast' },
  },
  'pr create': { values: { ...TEXT, B: 'base', H: 'head', l: 'label' }, switches: { d: 'draft' } },
  'pr edit': { words: 1, values: EDIT },
  'pr comment': { words: 1, values: COMMENT },
  'pr ready': { words: 1, switches: { undo: 'undo' } },
  'issue view': { words: 1, values: READ, switches: { c: 'comments' } },
  'issue list': { values: LIST },
  'issue create': { values: { ...TEXT, l: 'label' } },
  'issue edit': { words: 1, values: EDIT },
  'issue close': { words: 1, values: { r: 'reason', c: 'comment' } },
  'issue comment': { words: 1, values: COMMENT },
  'label list': { values: { ...READ, L: 'limit' } },
  'label create': {
    words: 1,
    values: { c: 'color', d: 'description' },
    switches: { f: 'force' },
  },
  'run view': {
    words: 1,
    values: { ...READ, j: 'job', a: 'attempt' },
    switches: {
      v: 'verbose',
      log: 'log',
      'log-failed': 'log-failed',
      'exit-status': 'exit-status',
    },
  },
  'run list': {
    values: {
      ...{ ...READ, L: 'limit', s: 'status' },
      ...{ b: 'branch', w: 'workflow', c: 'commit', e: 'event' },
    },
  },
  'run watch': {
    words: 1,
    values: { i: 'interval' },
    switches: { 'exit-status': 'exit-status', compact: 'compact' },
  },
};
const NUMBERED = /^(?:pr (?:edit|comment|ready)|issue (?:edit|close|comment))$/;

/** The command isn't one of these, or not in this form. */
class NotAllowed extends Error {}

/**
 * Reads the command strictly, so no spelling slips a flag past the list, and returns the
 * arguments for gh in one plain form.
 * @param {string[]} argv
 */
export function parseCommand(argv) {
  let rest = argv;
  /** @type {Record<string, string[]>} */
  const options = {};
  const early = /^(?:--repo|-R)(?:=(.*))?$/.exec(rest[0] ?? '');
  if (early) {
    const value = early[1] ?? rest[1];
    options.repo = [value ?? ''];
    rest = rest.slice(early[1] === undefined ? 2 : 1);
  }
  const name = rest.slice(0, 2).join(' ');
  const allowed = Object.hasOwn(ALLOWED, name) ? ALLOWED[name] : null;
  if (!allowed) throw new NotAllowed(`\`gh ${name}\` isn't allowed here`);
  const values = { R: 'repo', ...allowed.values };
  const switches = allowed.switches ?? {};
  const find = (
    /** @type {Flags} */ flags,
    /** @type {string} */ flag,
    /** @type {boolean} */ long,
  ) =>
    long
      ? Object.values(flags).find((f) => f === flag)
      : flag.length === 1 && Object.hasOwn(flags, flag)
        ? flags[flag]
        : undefined;

  /** @type {string[]} */
  const words = [];
  for (let i = 2; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('-')) {
      words.push(arg);
      continue;
    }
    const [, dashes, flag, inline] = /^(--?)([A-Za-z-]+)(?:=([\s\S]*))?$/.exec(arg) ?? [];
    const long = dashes === '--';
    const on = flag && find(switches, flag, long);
    const takes = flag && find(values, flag, long);
    if (on && inline === undefined) options[on] = ['true'];
    else if (takes) {
      const value = inline ?? rest[(i += 1)];
      if (value === undefined) throw new NotAllowed(`${arg} needs a value`);
      (options[takes] ??= []).push(value);
    } else {
      throw new NotAllowed(`${arg.split('=')[0]} isn't allowed with \`gh ${name}\``);
    }
  }
  if (words.length > (allowed.words ?? 0)) {
    throw new NotAllowed(`\`gh ${name}\` doesn't take ${words[allowed.words ?? 0]}`);
  }
  if (NUMBERED.test(name) && !/^\d+$/.test(words[0] ?? '')) {
    throw new NotAllowed(`\`gh ${name}\` needs a number`);
  }
  if (options.repo && !options.repo.every((r) => /^[\w.-]+\/[\w.-]+$/.test(r))) {
    throw new NotAllowed('--repo needs owner/name');
  }
  // The others are the product's own, or the owner's.
  if (name === 'label create' && !/^factory:[a-z-]+$/.test(words[0] ?? ''))
    throw new NotAllowed('`gh label create` needs a name that starts with factory:');
  if (name === 'pr create') checkCreate(options);
  return { name, words, options, switches: Object.values(switches) };
}

/** @param {Record<string, string[]>} options */
function checkCreate({ base = [], head = [] }) {
  if (base.length !== 1) throw new NotAllowed('`gh pr create` needs one --base');
  if (base[0] === 'develop') return;
  if (base[0] === 'main' && head.length === 1 && /^factory\/(?:spec|adopt$)/.test(head[0])) return;
  throw new NotAllowed(
    `\`gh pr create\` opens PRs into develop, or into main from a --head that starts factory/spec or is factory/adopt, not into ${base[0]}`,
  );
}

/**
 * The text of a body file, or stdin. It goes to gh as stdin, where lib/gh.mjs takes Railway
 * addresses out. The file itself isn't changed.
 * @param {string} file
 */
function bodyFile(file) {
  try {
    return readFileSync(file === '-' ? 0 : file, 'utf8');
  } catch (err) {
    throw new NotAllowed(`can't read ${file}: ${/** @type {Error} */ (err).message}`);
  }
}

/** @param {string[]} argv */
function main(argv) {
  if (argv.length === 0 || argv[0] === '--help') {
    process.stderr.write(`${USAGE}\n`);
    return argv.length ? 0 : 2;
  }
  try {
    const { name, words, options, switches } = parseCommand(argv);
    const repo = options.repo ? ['--repo', options.repo[options.repo.length - 1]] : [];
    /** @type {string | undefined} */
    let input;
    if (options['body-file']) {
      input = bodyFile(options['body-file'][options['body-file'].length - 1]);
      options['body-file'] = ['-'];
    }
    const args = [...name.split(' '), ...words, ...repo];
    for (const [flag, given] of Object.entries(options)) {
      if (flag === 'repo') continue;
      for (const value of given) {
        args.push(...(switches.includes(flag) ? [`--${flag}`] : [`--${flag}=${value}`]));
      }
    }
    if (name === 'pr edit') {
      const { state } = ghJson(['pr', 'view', words[0], ...repo, '--json', 'state']);
      if (state !== 'OPEN')
        throw new NotAllowed(`PR #${words[0]} is ${state.toLowerCase()}, not open`);
    }
    // GitHub's issues include its PRs, and gh would close or edit one here.
    if (name === 'issue edit' || name === 'issue close') {
      const { url } = ghJson(['issue', 'view', words[0], ...repo, '--json', 'url']);
      if (!/\/issues\/\d+$/.test(url)) throw new NotAllowed(`#${words[0]} is a PR, not an issue`);
    }
    const out = ghStatus(args, { input });
    process.stdout.write(out.stdout);
    if (out.stderr)
      process.stderr.write(out.stderr.endsWith('\n') ? out.stderr : `${out.stderr}\n`);
    return exitCode(name, options, out);
  } catch (err) {
    process.stderr.write(`gh.mjs: ${/** @type {Error} */ (err).message}\n`);
    if (err instanceof NotAllowed || err instanceof UnsupportedGhError) return 2;
    // 1 would read as an answer: a failed check.
    return 4;
  }
}

/**
 * gh exits non-zero both for an answer (a check failed) and when GitHub can't be reached. Only
 * the answers keep their code.
 * @param {string} name @param {Record<string, string[]>} options
 * @param {{ status: number, stderr: string }} out
 */
function exitCode(name, options, { status, stderr }) {
  if (status === 0) return 0;
  const answered = !stderr.trim() || /^no checks reported/.test(stderr);
  if (answered && (name === 'pr checks' || options['exit-status'])) return status;
  return 4;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

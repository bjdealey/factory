// @ts-check
// T13: the guard's shell parser. shell-cases.json lists what each command line splits into;
// every case was checked by hand when it was added. Add a case for each new disguise found.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { argv, parseCommand, programName } from '../../plugins/factory/guard/lib/shell.mjs';

/** @typedef {import('../../plugins/factory/guard/lib/shell.mjs').Dialect} Dialect */
/** @typedef {{ dialect: Dialect, input: string, commands: object[], opaque: string[] }} Case */

/** @type {Case[]} */
const cases = JSON.parse(readFileSync(new URL('./shell-cases.json', import.meta.url), 'utf8'));

/**
 * The parse in the shape the fixtures use: keys only when they say something.
 * @param {string} input
 * @param {Dialect} dialect
 */
function summarise(input, dialect) {
  const parsed = parseCommand(input, dialect);
  const commands = parsed.commands.map((c) => {
    /** @type {Record<string, unknown>} */
    const o = { argv: argv(c) };
    if (c.via.length) o.via = c.via;
    if (c.wrapper) o.wrapper = true;
    if (c.incomplete) o.incomplete = true;
    if (c.pipeIn) o.pipeIn = true;
    const dynamic = c.words.filter((w) => w.dynamic).map((w) => w.raw);
    if (dynamic.length) o.dynamic = dynamic;
    if (c.redirects.length) o.redirects = c.redirects.map((r) => `${r.op} ${r.target.text}`);
    if (c.heredoc !== null) o.heredoc = c.heredoc;
    return o;
  });
  return { commands, opaque: parsed.opaque };
}

describe('parseCommand fixtures', () => {
  it('has at least 40 cases across bash, PowerShell and cmd', () => {
    assert.ok(cases.length >= 40, `${cases.length} cases`);
    for (const dialect of ['bash', 'powershell', 'cmd']) {
      assert.ok(
        cases.some((c) => c.dialect === dialect),
        dialect,
      );
    }
  });
  for (const c of cases) {
    it(`${c.dialect}: ${c.input.replace(/\n/g, '⏎')}`, () => {
      assert.deepEqual(summarise(c.input, c.dialect), { commands: c.commands, opaque: c.opaque });
    });
  }
});

describe('parseCommand robustness', () => {
  it('never throws, whatever it is given', () => {
    const alphabet = ` \t\n'"\`$(){}[]<>|&;\\#=%^@!*?~-abcgh/:.0123456789`;
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    for (let k = 0; k < 2000; k++) {
      let text = '';
      const length = next() % 60;
      for (let j = 0; j < length; j++) text += alphabet[next() % alphabet.length];
      for (const dialect of /** @type {Dialect[]} */ (['bash', 'powershell', 'cmd'])) {
        const parsed = parseCommand(text, dialect);
        assert.ok(Array.isArray(parsed.commands) && Array.isArray(parsed.opaque), text);
      }
    }
  });

  it('treats non-strings as empty input', () => {
    // @ts-expect-error: checking a wrong type at run time
    assert.deepEqual(parseCommand(undefined), { commands: [], opaque: [] });
    // @ts-expect-error: checking a wrong type at run time
    assert.deepEqual(parseCommand(42).commands.map(argv), [['42']]);
  });

  it('marks wrappers nested past the depth limit as opaque', () => {
    let text = 'git push origin main';
    for (let k = 0; k < 10; k++) text = `bash -c ${JSON.stringify(text)}`;
    const parsed = parseCommand(text);
    assert.ok(
      parsed.opaque.some((o) => o.includes('too deeply')),
      parsed.opaque.join('; '),
    );
  });

  it('stays fast on long input', () => {
    const text = Array.from({ length: 400 }, (_, k) => `echo "line ${k}" && git status`).join('; ');
    const start = performance.now();
    const parsed = parseCommand(text);
    assert.equal(parsed.commands.length, 800);
    assert.ok(performance.now() - start < 150, `${Math.round(performance.now() - start)} ms`);
  });
});

describe('programName', () => {
  const expected = {
    gh: 'gh',
    'GH.EXE': 'gh',
    'C:/Program Files/GitHub CLI/gh.exe': 'gh',
    'C:\\Program Files\\GitHub CLI\\gh.exe': 'gh',
    '/usr/bin/git': 'git',
    'eas-cli@latest': 'eas',
    'eas-cli': 'eas',
    '@railway/cli': 'railway',
    '@railway/cli@3.17.0': 'railway',
    '@changesets/cli': 'changeset',
    'electron-builder@26': 'electron-builder',
    'npm.cmd': 'npm',
    'pnpm.CMD': 'pnpm',
    'build.ps1': 'build',
    python3: 'python',
    'Set-Content': 'set-content',
  };
  for (const [input, name] of Object.entries(expected)) {
    it(`${input} → ${name}`, () => assert.equal(programName(input), name));
  }
});

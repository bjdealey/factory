// @ts-check
// Splits a shell command line into the simple commands it would run, so the guard can check
// each one. It reads enough bash (Git Bash on Windows, Linux), PowerShell and cmd.exe syntax
// to see through quoting, compound commands, wrappers (`bash -c`, `pwsh -Command`, `cmd /c`,
// `npx`, `pnpm exec`, `env`, `VAR=…`, …) and `$(…)` / backtick substitutions. It never throws:
// anything it can't follow is listed in `opaque`, so the guard can fail closed.

/** @typedef {'bash' | 'powershell' | 'cmd'} Dialect */
/** @typedef {{ raw: string, inner: string }} Substitution */
/**
 * @typedef {object} Word
 * @property {string} text        the word with quotes and escapes removed
 * @property {string} raw         the word as written
 * @property {boolean} dynamic    part of it is only known at run time ($VAR, $(…), %VAR%, …),
 *                                   or it is several words (bash's `{a,b}` and `{1..3}`)
 * @property {boolean} quoted
 * @property {Substitution[]} subs  command substitutions inside the word
 */
/** @typedef {{ op: string, target: Word }} Redirect */
/**
 * @typedef {object} Command
 * @property {Word[]} words          the program and its arguments, with wrappers removed
 * @property {Redirect[]} redirects
 * @property {string | null} heredoc the here-document fed to this command, if any
 * @property {boolean} pipeIn        stdin comes from the previous command in a pipeline
 * @property {boolean} incomplete    more arguments arrive at run time (xargs)
 * @property {boolean} wrapper       a shell that runs other text (`bash -c`); only its
 *                                   redirects matter, the text it runs is listed separately
 * @property {string[]} via          wrappers removed to reach this command, outermost first
 */
/** @typedef {{ commands: Command[], opaque: string[] }} Parsed */
/**
 * @typedef {object} RawCommand
 * @property {Word[]} words
 * @property {Redirect[]} redirects
 * @property {string | null} heredoc
 * @property {boolean} pipeIn
 */

const MAX_DEPTH = 6;

/**
 * @param {string} source
 * @param {Dialect} [dialect]
 * @returns {Parsed}
 */
export function parseCommand(source, dialect = 'bash') {
  /** @type {Parsed} */
  const out = { commands: [], opaque: [] };
  try {
    parseInto(String(source ?? ''), dialect, 0, [], out);
  } catch (err) {
    out.opaque.push(`parser error: ${err instanceof Error ? err.message : String(err)}`);
  }
  return out;
}

/** @param {Command} command */
export const argv = (command) => command.words.map((w) => w.text);

const ALIASES = /** @type {Record<string, string>} */ ({
  'eas-cli': 'eas',
  '@railway/cli': 'railway',
  '@changesets/cli': 'changeset',
  python3: 'python',
  py: 'python',
});

/**
 * The program a command word names: lower-case, without its directory, `.exe`/`.cmd` suffix or
 * npx version (`C:/Program Files/GitHub CLI/gh.exe` → `gh`, `eas-cli@latest` → `eas`).
 * @param {string} text
 */
export function programName(text) {
  let t = String(text).trim().replace(/\\/g, '/');
  const scoped = /^@[^/@\s]+\/[^/@\s]+/.exec(t);
  if (scoped) t = scoped[0];
  else {
    t = t.slice(t.lastIndexOf('/') + 1);
    t = t.replace(/@[^@]*$/, '') || t;
  }
  t = t.toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '');
  return ALIASES[t] ?? t;
}

const BASH_KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'do',
  'done',
  'while',
  'until',
  'for',
  'case',
  'esac',
  'select',
  'function',
  'coproc',
  '{',
  '}',
  '!',
  'time',
]);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'fish']);
const ECHOES = new Set(['echo', 'printf', 'write-output', 'write-host']);
const STORE_TOOLS = new Set(['eas', 'testflight', 'fastlane']);
const NPX_VALUE_OPTS =
  /^(-p|--package|-w|--workspace|--prefix|--registry|--cache|--userconfig|--loglevel)$/;
const PNPM_BUILTINS = new Set(
  (
    'add audit bin c ci config create dedupe deploy doctor env fetch i import init install ' +
    'install-test it licenses link list ll ls outdated pack patch patch-commit prune publish ' +
    'rb rebuild recursive remove rm root run server setup start store t test un uninstall ' +
    'unlink up update why'
  ).split(' '),
);
const YARN_BUILTINS = new Set(
  (
    'add bin cache config constraints dedupe explain info init install link node npm pack ' +
    'patch plugin publish rebuild remove run set test unlink up upgrade version why workspaces'
  ).split(' '),
);

/**
 * @param {string} src
 * @param {Dialect} dialect
 * @param {number} depth
 * @param {string[]} via
 * @param {Parsed} out
 */
function parseInto(src, dialect, depth, via, out) {
  if (depth > MAX_DEPTH) {
    out.opaque.push('commands nested too deeply to follow');
    return;
  }
  const raws = scan(src, dialect, depth, via, out);
  raws.forEach((raw, k) =>
    expand(raw, raw.pipeIn ? raws[k - 1] : undefined, dialect, depth, via, out),
  );
}

/**
 * Whether bash would make several words of one: `{a,b}` or `{1..3}`. Not `{}` or `{owner}`.
 * @param {string} bare  the word's unquoted characters, in place
 */
function expandsBraces(bare) {
  if (/\{(-?\d+\.\.-?\d+|[A-Za-z]\.\.[A-Za-z])(\.\.-?\d+)?\}/.test(bare)) return true;
  /** @type {boolean[]} for each open brace, whether it has had a comma */
  const open = [];
  for (let k = 0; k < bare.length; k++) {
    if (bare[k] === '{') open.push(false);
    else if (bare[k] === ',' && open.length) open[open.length - 1] = true;
    // Inside a word, bash reads the `}` of a `{}` as text, so `x{},y}` still expands.
    else if (bare[k] === '}' && !(k > 1 && bare[k - 1] === '{') && open.pop()) return true;
  }
  return false;
}

/**
 * Tokenises `src` into simple commands. Commands inside substitutions, subshells and
 * PowerShell script blocks are parsed straight into `out`.
 * @param {string} src
 * @param {Dialect} dialect
 * @param {number} depth
 * @param {string[]} via
 * @param {Parsed} out
 * @returns {RawCommand[]}
 */
function scan(src, dialect, depth, via, out) {
  const bash = dialect === 'bash';
  const ps = dialect === 'powershell';
  const cmdx = dialect === 'cmd';
  const n = src.length;
  /** @type {RawCommand[]} */
  const commands = [];
  /** @param {boolean} pipeIn @returns {RawCommand} */
  const fresh = (pipeIn) => ({ words: [], redirects: [], heredoc: null, pipeIn });
  let cmd = fresh(false);
  // `bare` keeps the unquoted characters in their places, to find brace expansions.
  /** @type {(Word & { start: number, bare: string }) | null} */
  let word = null;
  /** @type {string | null} */
  let pendingOp = null;
  /** @type {{ delim: string, strip: boolean, raw: RawCommand }[]} */
  let heredocs = [];
  let hasHeredoc = false;
  let i = 0;

  /** @param {string} inner */
  const sub = (inner) => parseInto(inner, dialect, depth + 1, via, out);
  const cur = () =>
    (word ??= { text: '', raw: '', dynamic: false, quoted: false, subs: [], start: i, bare: '' });
  /** @param {string} s */
  const add = (s) => {
    cur().text += s;
  };
  /** @param {string} c  a character written without quotes or escapes */
  const addBare = (c) => {
    const w = cur();
    w.bare = w.bare.padEnd(w.text.length, '_') + c;
    add(c);
  };
  /** @param {string} s @param {string} [inner] */
  const addDynamic = (s, inner) => {
    const w = cur();
    w.text += s;
    w.dynamic = true;
    if (inner !== undefined) w.subs.push({ raw: s, inner: inner.trim() });
  };

  function endWord() {
    if (!word) return;
    const { start, bare, ...rest } = word;
    /** @type {Word} */
    const done = { ...rest, raw: src.slice(start, i) };
    if (bash && expandsBraces(bare)) done.dynamic = true;
    word = null;
    if (pendingOp === '<<' || pendingOp === '<<-') {
      heredocs.push({ delim: done.text, strip: pendingOp === '<<-', raw: cmd });
      hasHeredoc = true;
    } else if (pendingOp) cmd.redirects.push({ op: pendingOp, target: done });
    else cmd.words.push(done);
    pendingOp = null;
  }

  /** @param {boolean} pipeNext */
  function endCommand(pipeNext) {
    endWord();
    if (pendingOp) out.opaque.push(`redirection ${pendingOp} has no target`);
    pendingOp = null;
    if (cmd.words.length || cmd.redirects.length || hasHeredoc) commands.push(cmd);
    cmd = fresh(pipeNext);
    hasHeredoc = false;
  }

  function readHeredocs() {
    for (const h of heredocs) {
      /** @type {string[]} */
      const lines = [];
      while (i < n) {
        let end = src.indexOf('\n', i);
        if (end < 0) end = n;
        const line = src.slice(i, end).replace(/\r$/, '');
        i = end + 1;
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
        lines.push(line);
      }
      h.raw.heredoc = lines.join('\n');
    }
    heredocs = [];
    if (i > n) i = n;
  }

  /**
   * Index of the bracket closing the one at `open`, skipping quoted text; -1 if none.
   * @param {number} open
   * @param {string} o
   * @param {string} c
   */
  function matchClose(open, o, c) {
    let level = 0;
    for (let j = open; j < n; j++) {
      const ch = src[j];
      if ((bash && ch === '\\') || (ps && ch === '`') || (cmdx && ch === '^')) {
        j++;
        continue;
      }
      if (ch === "'" && !cmdx) {
        j++;
        while (j < n && !(src[j] === "'" && !(ps && src[j + 1] === "'")))
          j += ps && src[j] === "'" ? 2 : 1;
        if (j >= n) return -1;
        continue;
      }
      if (ch === '"') {
        j++;
        while (j < n && src[j] !== '"')
          j += (bash && src[j] === '\\') || (ps && src[j] === '`') ? 2 : 1;
        if (j >= n) return -1;
        continue;
      }
      if (ch === o) level++;
      else if (ch === c && --level === 0) return j;
    }
    return -1;
  }

  /**
   * Reads a `$…` expansion at `at`; returns the index after it.
   * @param {number} at
   * @param {boolean} inQuotes
   */
  function readDollar(at, inQuotes) {
    const nx = src[at + 1];
    if (nx === '(') {
      const end = matchClose(at + 1, '(', ')');
      if (end < 0) {
        out.opaque.push('unterminated $(');
        sub(src.slice(at + 2));
        addDynamic(src.slice(at), src.slice(at + 2));
        return n;
      }
      const inner = src.slice(at + 2, end);
      sub(inner);
      addDynamic(src.slice(at, end + 1), inner);
      return end + 1;
    }
    if (nx === '{') {
      const end = matchClose(at + 1, '{', '}');
      addDynamic(end < 0 ? src.slice(at) : src.slice(at, end + 1));
      return end < 0 ? n : end + 1;
    }
    if (bash && !inQuotes && nx === "'") {
      let j = at + 2;
      let text = '';
      const ESC = /** @type {Record<string, string>} */ ({
        n: '\n',
        t: '\t',
        r: '\r',
        '\\': '\\',
        "'": "'",
        '"': '"',
      });
      while (j < n && src[j] !== "'") {
        if (src[j] === '\\' && j + 1 < n) {
          const hex = /^x([0-9a-fA-F]{1,2})/.exec(src.slice(j + 1));
          if (hex) {
            text += String.fromCharCode(parseInt(hex[1], 16));
            j += 1 + hex[0].length;
          } else {
            text += ESC[src[j + 1]] ?? src[j + 1];
            j += 2;
          }
          continue;
        }
        text += src[j++];
      }
      cur().quoted = true;
      add(text);
      return j + 1;
    }
    if (bash && !inQuotes && nx === '"') return readDouble(at + 2);
    const re = ps ? /^\$(?:\w+:)?\w+|^\$[?^$_]/ : /^\$(?:[A-Za-z_]\w*|[0-9?$!#@*-])/;
    const m = re.exec(src.slice(at));
    if (m) {
      addDynamic(m[0]);
      return at + m[0].length;
    }
    add('$');
    return at + 1;
  }

  /** @param {number} at index of the opening backtick */
  function readBacktick(at) {
    let j = at + 1;
    let inner = '';
    while (j < n && src[j] !== '`') {
      if (src[j] === '\\' && '`\\$'.includes(src[j + 1] ?? '')) {
        inner += src[j + 1];
        j += 2;
        continue;
      }
      inner += src[j++];
    }
    if (j >= n) out.opaque.push('unterminated backtick');
    sub(inner);
    addDynamic(`\`${inner}\``, inner);
    return j < n ? j + 1 : n;
  }

  /**
   * Reads a double-quoted string whose body starts at `start`; returns the index after it.
   * @param {number} start
   */
  function readDouble(start) {
    let j = start;
    cur().quoted = true;
    while (j < n) {
      const ch = src[j];
      if (ch === '"') {
        if ((ps || cmdx) && src[j + 1] === '"' && ps) {
          add('"');
          j += 2;
          continue;
        }
        return j + 1;
      }
      if (bash && ch === '\\') {
        const nx = src[j + 1];
        if (nx === '\n') j += 2;
        else if (nx !== undefined && '$`"\\'.includes(nx)) {
          add(nx);
          j += 2;
        } else {
          add(ch);
          j++;
        }
        continue;
      }
      if (ps && ch === '`') {
        const nx = src[j + 1];
        if (nx !== undefined) add(nx === 'n' ? '\n' : nx === 't' ? '\t' : nx);
        j += 2;
        continue;
      }
      if (cmdx && ch === '%') {
        const m = /^%[\w()~:,=.-]+%/.exec(src.slice(j));
        if (m) {
          addDynamic(m[0]);
          j += m[0].length;
          continue;
        }
      }
      if (!cmdx && ch === '$') {
        j = readDollar(j, true);
        continue;
      }
      if (bash && ch === '`') {
        j = readBacktick(j);
        continue;
      }
      add(ch);
      j++;
    }
    out.opaque.push('unterminated quote');
    return n;
  }

  /**
   * Reads a redirection operator at `i` and leaves `pendingOp` set for its target.
   * @param {string} op
   */
  function startRedirect(op) {
    if (word && !word.quoted && /^\d+$/.test(word.text)) word = null;
    else endWord();
    i += op.length;
    if (src[i] === '&') {
      const dup = /^&(\d+|-)(?=$|[\s;&|)])/.exec(src.slice(i));
      if (dup) {
        i += dup[0].length;
        return;
      }
      i++;
    }
    pendingOp = op === '<>' ? '<' : op;
    while (src[i] === ' ' || src[i] === '\t') i++;
  }

  while (i < n) {
    const c = src[i];
    const nx = src[i + 1];

    if (c === ' ' || c === '\t' || c === '\r' || c === '\f') {
      endWord();
      i++;
      continue;
    }
    if (c === '\n') {
      endCommand(false);
      i++;
      if (heredocs.length) readHeredocs();
      continue;
    }

    // Escapes and line continuations.
    if ((bash && c === '\\') || (ps && c === '`') || (cmdx && c === '^')) {
      if (nx === '\n') i += 2;
      else if (nx === '\r' && src[i + 2] === '\n') i += 3;
      else if (nx !== undefined) {
        add(nx);
        i += 2;
      } else i++;
      continue;
    }

    // Comments.
    if ((bash || ps) && c === '#' && word === null) {
      const end = src.indexOf('\n', i);
      i = end < 0 ? n : end;
      continue;
    }
    if (ps && c === '<' && nx === '#') {
      const end = src.indexOf('#>', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }

    // PowerShell's stop-parsing token: the rest of the line is passed on as is.
    if (ps && word === null && src.startsWith('--%', i)) {
      let end = src.indexOf('\n', i);
      if (end < 0) end = n;
      for (const part of src
        .slice(i + 3, end)
        .trim()
        .split(/\s+/)
        .filter(Boolean)) {
        cmd.words.push({ text: part, raw: part, dynamic: false, quoted: false, subs: [] });
      }
      i = end;
      continue;
    }

    // Quotes.
    if (c === "'" && !cmdx) {
      if (ps) {
        let j = i + 1;
        let text = '';
        while (j < n) {
          if (src[j] === "'") {
            if (src[j + 1] === "'") {
              text += "'";
              j += 2;
              continue;
            }
            break;
          }
          text += src[j++];
        }
        if (j >= n) out.opaque.push('unterminated quote');
        cur().quoted = true;
        add(text);
        i = j + 1;
        continue;
      }
      const end = src.indexOf("'", i + 1);
      cur().quoted = true;
      if (end < 0) {
        out.opaque.push('unterminated quote');
        add(src.slice(i + 1));
        i = n;
      } else {
        add(src.slice(i + 1, end));
        i = end + 1;
      }
      continue;
    }
    if (c === '"') {
      i = readDouble(i + 1);
      continue;
    }

    // PowerShell here-strings: @" … "@ and @' … '@, each delimiter on its own line.
    if (ps && c === '@' && (nx === '"' || nx === "'")) {
      const lineEnd = src.indexOf('\n', i + 2);
      if (lineEnd >= 0 && src.slice(i + 2, lineEnd).trim() === '') {
        const closer = `\n${nx}@`;
        const close = src.indexOf(closer, lineEnd);
        const body = (close < 0 ? src.slice(lineEnd + 1) : src.slice(lineEnd + 1, close)).replace(
          /\r$/,
          '',
        );
        cur().quoted = true;
        if (nx === '"' && body.includes('$')) addDynamic(body);
        else add(body);
        i = close < 0 ? n : close + closer.length;
        continue;
      }
    }

    // Expansions and substitutions.
    if (c === '$' && !cmdx) {
      i = readDollar(i, false);
      continue;
    }
    if (bash && c === '`') {
      i = readBacktick(i);
      continue;
    }
    if (cmdx && c === '%') {
      const m = /^%[\w()~:,=.-]+%/.exec(src.slice(i));
      if (m) {
        addDynamic(m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (ps && c === '@' && nx === '(') {
      const end = matchClose(i + 1, '(', ')');
      const inner = end < 0 ? src.slice(i + 2) : src.slice(i + 2, end);
      sub(inner);
      addDynamic(end < 0 ? src.slice(i) : src.slice(i, end + 1), inner);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (ps && c === '@' && word === null && /[A-Za-z_]/.test(nx ?? '')) {
      const m = /^@\w+/.exec(src.slice(i));
      addDynamic(m ? m[0] : '@');
      i += m ? m[0].length : 1;
      continue;
    }
    if (ps && c === '{') {
      const end = matchClose(i, '{', '}');
      const inner = end < 0 ? src.slice(i + 1) : src.slice(i + 1, end);
      sub(inner);
      addDynamic(end < 0 ? src.slice(i) : src.slice(i, end + 1), inner);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if ((bash || cmdx) && c === '>' && nx === '(' && bash) {
      // process substitution >( … ), handled with <( … ) below
    }
    if (bash && (c === '<' || c === '>') && nx === '(') {
      const end = matchClose(i + 1, '(', ')');
      const inner = end < 0 ? src.slice(i + 2) : src.slice(i + 2, end);
      sub(inner);
      addDynamic(end < 0 ? src.slice(i) : src.slice(i, end + 1), inner);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (c === '(') {
      if (bash && word !== null) {
        addBare(c);
        i++;
        continue;
      }
      const end = matchClose(i, '(', ')');
      const inner = end < 0 ? src.slice(i + 1) : src.slice(i + 1, end);
      sub(inner);
      if (ps || word !== null) addDynamic(end < 0 ? src.slice(i) : src.slice(i, end + 1), inner);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (c === ')') {
      endCommand(false);
      i++;
      continue;
    }

    // Separators.
    if (c === ';') {
      endCommand(false);
      i += nx === ';' ? 2 : 1;
      continue;
    }
    if (c === '|') {
      if (nx === '|') {
        endCommand(false);
        i += 2;
      } else {
        endCommand(true);
        i += bash && nx === '&' ? 2 : 1;
      }
      continue;
    }
    if (c === '&') {
      if (nx === '&') {
        endCommand(false);
        i += 2;
        continue;
      }
      if (bash && nx === '>') {
        endWord();
        startRedirect(src.startsWith('&>>', i) ? '&>>' : '&>');
        continue;
      }
      if (ps && word === null && cmd.words.length === 0) {
        i++; // the call operator
        continue;
      }
      endCommand(false);
      i++;
      continue;
    }

    // Redirections.
    if (c === '>' || c === '<' || (ps && c === '*' && nx === '>' && word === null)) {
      let op;
      if (c === '*') op = src.startsWith('*>>', i) ? '*>>' : '*>';
      else if (c === '>')
        op = src.startsWith('>>', i) ? '>>' : src.startsWith('>|', i) ? '>|' : '>';
      else if (src.startsWith('<<<', i)) op = '<<<';
      else if (src.startsWith('<<-', i)) op = '<<-';
      else if (src.startsWith('<<', i)) op = '<<';
      else if (src.startsWith('<>', i)) op = '<>';
      else op = '<';
      startRedirect(op);
      continue;
    }

    addBare(c);
    i++;
  }
  endCommand(false);
  return commands;
}

/**
 * @param {Word[]} words
 * @returns {string}
 */
const joinText = (words) => words.map((w) => w.text).join(' ');

/**
 * Removes wrappers from a raw command and adds the command (or the commands a wrapped shell
 * runs) to `out`.
 * @param {RawCommand} raw
 * @param {RawCommand | undefined} prev  the command piping into this one
 * @param {Dialect} dialect
 * @param {number} depth
 * @param {string[]} via
 * @param {Parsed} out
 */
function expand(raw, prev, dialect, depth, via, out) {
  let words = [...raw.words];
  const chain = [...via];
  let incomplete = false;

  /** @param {Word[]} w @param {boolean} [wrapper] */
  const emit = (w, wrapper = false) =>
    out.commands.push({
      words: w,
      redirects: raw.redirects,
      heredoc: raw.heredoc,
      pipeIn: raw.pipeIn,
      incomplete,
      wrapper,
      via: [...chain],
    });
  /** @param {string} text @param {Dialect} d @param {string} who */
  const runScript = (text, d, who) => parseInto(text, d, depth + 1, [...chain, who], out);

  /**
   * A shell that reads its commands from stdin: a here-document, a here-string, or a pipe.
   * @param {Dialect} d
   * @param {string} who
   */
  const fromStdin = (d, who) => {
    const hereString = raw.redirects.find((r) => r.op === '<<<');
    if (raw.heredoc !== null) runScript(raw.heredoc, d, who);
    else if (hereString) runScript(hereString.target.text, d, who);
    else if (raw.pipeIn) {
      const source = prev ? programName(prev.words[0]?.text ?? '') : '';
      if (prev && ECHOES.has(source)) {
        const args = prev.words.slice(1).filter((w) => !/^-[neE]+$/.test(w.text));
        if (args.some((w) => w.dynamic))
          out.opaque.push(`${who} runs piped text only known at run time`);
        runScript(joinText(args), d, who);
      } else if (prev && prev.heredoc !== null) runScript(prev.heredoc, d, who);
      else out.opaque.push(`${who} runs commands piped from ${source || 'another command'}`);
    }
  };

  for (let guard = 0; guard < 24 && words.length; guard++) {
    // Keywords, the cmd.exe echo-off prefix, and leading VAR=value assignments.
    while (words.length && dialect === 'bash' && BASH_KEYWORDS.has(words[0].raw)) words.shift();
    if (words.length && dialect === 'cmd' && /^@/.test(words[0].raw)) {
      const text = words[0].text.replace(/^@/, '');
      words = text
        ? [{ ...words[0], text, raw: words[0].raw.slice(1) }, ...words.slice(1)]
        : words.slice(1);
    }
    if (dialect === 'bash')
      while (words.length && /^[A-Za-z_]\w*=/.test(words[0].raw)) words.shift();
    if (!words.length) return;

    const prog = programName(words[0].text);
    const rest = words.slice(1);
    const t = (/** @type {number} */ k) => rest[k]?.text ?? '';
    /** @type {Word[] | null} */
    let next = null;

    if (SHELLS.has(prog)) {
      let k = 0;
      let hasC = false;
      let hasS = false;
      for (; k < rest.length; k++) {
        const o = t(k);
        if (o === '--' || o === '-') {
          k++;
          break;
        }
        if (/^[-+]o$/.test(o) || o === '--rcfile' || o === '--init-file') k++;
        else if (/^-[A-Za-z]+$/.test(o)) {
          hasC ||= o.includes('c');
          hasS ||= o.includes('s');
        } else if (!/^(--|\+)/.test(o)) break;
      }
      if (hasC) {
        const script = rest[k];
        if (!script) out.opaque.push(`${prog} -c has no command`);
        else {
          if (script.dynamic) out.opaque.push(`${prog} -c runs text only known at run time`);
          runScript(script.text, 'bash', prog);
        }
        emit(words, true);
        return;
      }
      // With -s, or with no script file, the commands come from stdin.
      if (!rest[k] || hasS) fromStdin('bash', prog);
      emit(words, true);
      return;
    }

    if (prog === 'pwsh' || prog === 'powershell') {
      let k = 0;
      /** @type {Word[] | null} */
      let script = null;
      /** @type {Word | null} */
      let encoded = null;
      let file = false;
      const VALUE =
        /^(executionpolicy|ex|ep|windowstyle|w|workingdirectory|wd|configurationname|outputformat|of|o|inputformat|if|version|v|psconsolefile|custompipename|settingsfile|configurationfile)$/;
      for (; k < rest.length; k++) {
        const o = t(k);
        if (!(o.startsWith('-') || (prog === 'powershell' && o.startsWith('/')))) break;
        const name = o
          .replace(/^(--?|\/)/, '')
          .toLowerCase()
          .split(':')[0];
        if (name === 'c' || (name.length >= 3 && 'command'.startsWith(name))) {
          script = rest.slice(k + 1);
          break;
        }
        if (
          name === 'e' ||
          name === 'ec' ||
          (name.length >= 3 && 'encodedcommand'.startsWith(name))
        ) {
          encoded = rest[k + 1] ?? null;
          break;
        }
        if (name === 'f' || (name.length >= 2 && 'file'.startsWith(name))) {
          file = true;
          break;
        }
        if (VALUE.test(name)) k++;
      }
      if (script && !(script.length === 1 && script[0].text === '-')) {
        if (script.some((w) => w.dynamic))
          out.opaque.push(`${prog} runs text only known at run time`);
        runScript(joinText(script), 'powershell', prog);
      } else if (encoded) {
        const decoded = encoded.dynamic ? null : decodeUtf16(encoded.text);
        if (decoded === null) out.opaque.push(`${prog} -EncodedCommand could not be decoded`);
        else runScript(decoded, 'powershell', prog);
      } else if (script || (!file && !rest[k])) fromStdin('powershell', prog);
      else if (!file && rest[k] && (prog === 'powershell' || !/\.ps1$/i.test(t(k)))) {
        runScript(joinText(rest.slice(k)), 'powershell', prog);
      }
      emit(words, true);
      return;
    }

    if (prog === 'cmd') {
      const k = rest.findIndex((w) => /^\/[ck]/i.test(w.text));
      if (k >= 0) {
        const script = [rest[k].text.slice(2), ...rest.slice(k + 1).map((w) => w.text)]
          .join(' ')
          .trim();
        if (rest.slice(k).some((w) => w.dynamic))
          out.opaque.push('cmd /c runs text only known at run time');
        runScript(script, 'cmd', 'cmd');
      } else fromStdin('cmd', 'cmd');
      emit(words, true);
      return;
    }

    if ((prog === 'eval' && dialect === 'bash') || prog === 'iex' || prog === 'invoke-expression') {
      const args = rest.filter((w) => !/^-command$/i.test(w.text));
      const d = prog === 'eval' ? 'bash' : 'powershell';
      if (args.length) {
        if (args.some((w) => w.dynamic))
          out.opaque.push(`${prog} runs text only known at run time`);
        runScript(joinText(args), d, prog);
      } else fromStdin(d, prog);
      emit(words, true);
      return;
    }

    switch (prog) {
      case 'env': {
        let k = 0;
        for (; k < rest.length; k++) {
          const o = t(k);
          if (o === '--') {
            k++;
            break;
          }
          if (o === '-S' || o === '--split-string') {
            runScript([t(k + 1), ...rest.slice(k + 2).map((w) => w.text)].join(' '), 'bash', 'env');
            emit(words, true);
            return;
          }
          if (['-u', '--unset', '-C', '--chdir'].includes(o)) k++;
          else if (!o.startsWith('-') && !/^[A-Za-z_]\w*=/.test(o)) break;
        }
        if (k < rest.length) next = rest.slice(k);
        break;
      }
      case 'sudo':
      case 'doas': {
        let k = 0;
        for (; k < rest.length && t(k).startsWith('-'); k++) {
          if (t(k) === '--') {
            k++;
            break;
          }
          if (/^-[ughpCDrtU]$/.test(t(k))) k++;
        }
        next = rest.slice(k);
        break;
      }
      case 'nohup':
      case 'builtin':
        next = rest;
        break;
      case 'exec':
      case 'time':
      case 'nice':
      case 'stdbuf': {
        let k = 0;
        for (; k < rest.length && t(k).startsWith('-'); k++) {
          if (/^(-a|-f|-o|-n|-i|-e)$/.test(t(k)) && !(prog === 'exec' && t(k) !== '-a')) k++;
        }
        next = rest.slice(k);
        break;
      }
      case 'command':
        if (/^-[vV]$/.test(t(0))) break;
        next = t(0) === '-p' ? rest.slice(1) : rest;
        break;
      case 'timeout': {
        let k = 0;
        for (; k < rest.length && t(k).startsWith('-'); k++) if (/^-[sk]$/.test(t(k))) k++;
        next = rest.slice(k + 1);
        break;
      }
      case 'xargs': {
        let k = 0;
        for (; k < rest.length && t(k).startsWith('-'); k++) {
          if (
            /^(-[nILPdEsa]|--(max-args|replace|max-lines|max-procs|delimiter|eof|max-chars|arg-file))$/.test(
              t(k),
            )
          )
            k++;
        }
        next = rest.slice(k);
        incomplete = next.length > 0;
        break;
      }
      case 'bundle':
      case 'bundler':
      case 'gem': {
        // `bundle exec <bin>` and `gem exec <bin>`, with options or a `_2.4.1_` version before exec.
        let k = 0;
        const skip = (/** @type {RegExp} */ takesValue) => {
          for (; k < rest.length && /^(-|_[\d.]+_$)/.test(t(k)); k++)
            if (takesValue.test(t(k))) k++;
        };
        skip(/^--gemfile$/);
        if (!/^e(xec?)?$|^exe$/.test(t(k))) break;
        k++;
        skip(/^(--gemfile|-g|--gem|-v|--version)$/);
        next = rest.slice(k);
        // `gem exec fastlane:2.219.0`
        if (prog === 'gem' && next.length)
          next[0] = { ...next[0], text: next[0].text.replace(/:[\w.]+$/, '') };
        break;
      }
      case 'rbenv':
      case 'asdf':
        if (t(0) === 'exec') next = rest.slice(1);
        break;
      case 'mise': {
        const k = rest.findIndex((w) => w.text === '--');
        const c = rest.findIndex((w) => /^(-c|--command)$/.test(w.text));
        if (!/^(exec|x)$/.test(t(0))) break;
        if (c > 0 && (k < 0 || c < k)) {
          if (rest[c + 1]?.dynamic) out.opaque.push('mise runs text only known at run time');
          runScript(t(c + 1), 'bash', prog);
          emit(words, true);
          return;
        }
        if (k > 0) next = rest.slice(k + 1);
        break;
      }
      case 'npx':
      case 'bunx':
      case 'pnpx': {
        let k = 0;
        for (; k < rest.length && t(k).startsWith('-'); k++) {
          if (t(k) === '--') {
            k++;
            break;
          }
          if (t(k) === '-c' || t(k) === '--call') {
            runScript(t(k + 1), 'bash', prog);
            emit(words, true);
            return;
          }
          if (NPX_VALUE_OPTS.test(t(k))) k++;
        }
        next = rest.slice(k);
        break;
      }
      case 'npm':
      case 'pnpm':
      case 'yarn':
      case 'bun': {
        const VALUE_OPTS =
          /^(--filter|-F|--dir|-C|--prefix|-w|--workspace|--reporter|--loglevel|--userconfig|--registry|--cache|--cwd)$/;
        // pnpm's -w means the workspace's root.
        const takesValue = (/** @type {string} */ o) =>
          VALUE_OPTS.test(o) && !(prog === 'pnpm' && o === '-w');
        let k = 0;
        for (; k < rest.length && t(k).startsWith('-'); k++) {
          if (takesValue(t(k))) k++;
        }
        const subcommand = t(k);
        const execs = {
          npm: ['exec', 'x'],
          pnpm: ['exec', 'dlx'],
          yarn: ['exec', 'dlx'],
          bun: ['x'],
        }[prog];
        let bin = subcommand === 'run' ? k + 1 : k;
        for (; bin < rest.length && t(bin).startsWith('-'); bin++) if (takesValue(t(bin))) bin++;
        if (execs.includes(subcommand)) {
          let j = k + 1;
          for (; j < rest.length && t(j).startsWith('-'); j++) {
            if (t(j) === '--') {
              j++;
              break;
            }
            if (t(j) === '-c' || t(j) === '--call' || t(j) === '--shell-mode') {
              runScript(
                rest
                  .slice(j + 1)
                  .map((w) => w.text)
                  .join(' '),
                'bash',
                prog,
              );
              emit(words, true);
              return;
            }
            if (/^(-p|--package)$/.test(t(j)) || takesValue(t(j))) j++;
          }
          next = rest.slice(j);
        } else if (prog === 'yarn' && subcommand === 'workspace') {
          next = [words[0], ...rest.slice(k + 2)];
        } else if (STORE_TOOLS.has(programName(t(bin)))) {
          // `yarn run <bin>` runs a package binary too, and `bun <bin>`. A script of that name counts.
          emit(words);
          next = rest.slice(bin);
        } else if (
          subcommand &&
          ((prog === 'pnpm' && !PNPM_BUILTINS.has(subcommand)) ||
            (prog === 'yarn' && !YARN_BUILTINS.has(subcommand)))
        ) {
          // `pnpm <bin>` and `yarn <bin>` run a package binary when no script has that name.
          emit(words);
          next = rest.slice(k);
        }
        break;
      }
      case 'start-process':
      case 'saps':
      case 'start': {
        if (prog === 'start' && dialect === 'bash') break;
        /** @type {Word | null} */
        let file = null;
        /** @type {Word[]} */
        let args = [];
        for (let k = 0; k < rest.length; k++) {
          const o = t(k).toLowerCase();
          if (/^-(filepath|f)$/.test(o)) file = rest[++k] ?? null;
          else if (/^-(argumentlist|args|a)$/.test(o)) args = rest.slice(k + 1, k + 2);
          else if (/^-(verb|workingdirectory|windowstyle|redirectstandard\w+|credential)$/.test(o))
            k++;
          else if (o.startsWith('-') || (dialect === 'cmd' && o.startsWith('/'))) continue;
          else if (dialect === 'cmd' && !file && rest[k].quoted && rest[k].text === '') continue;
          else if (!file) file = rest[k];
          else if (dialect === 'cmd') args.push(rest[k]);
          else if (!args.length) args = [rest[k]];
        }
        if (file) {
          const split =
            dialect === 'cmd'
              ? args
              : args.flatMap((w) =>
                  w.text
                    .split(/[\s,]+/)
                    .filter(Boolean)
                    .map((text) => ({ ...w, text })),
                );
          next = [file, ...split];
        }
        break;
      }
      default:
        break;
    }

    if (next === null || next.length === 0) break;
    chain.push(prog);
    words = next;
  }
  if (words.length) emit(words);
  else if (raw.redirects.length) emit([]);
}

/**
 * Decodes a PowerShell -EncodedCommand argument (base64 of UTF-16LE text).
 * @param {string} text
 * @returns {string | null}
 */
function decodeUtf16(text) {
  if (!/^[A-Za-z0-9+/=\s]+$/.test(text)) return null;
  const decoded = Buffer.from(text, 'base64').toString('utf16le');
  return decoded.length ? decoded : null;
}

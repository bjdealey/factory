// @ts-check
// Which test a removed line of a diff belongs to (ADR 17). It reads the file as it was or, without
// that, the parts of it that the diff shows. What it can't be sure of belongs to no test.

/**
 * A part of a file that a diff shows, and the number of its first line in the file as it was.
 * @typedef {{ start: number, lines: { kind: '+' | '-' | ' ', text: string }[] }} Hunk
 */

/** What a test may have between its name and its bracket. Not describe, step or beforeEach: those aren't tests. */
const START =
  /^(\s*)(?:it|test)((?:\.(?:concurrent|sequential|skip|only|todo|failing|fails|fail|fixme))*)(\.(?:each|for))?\s*(?=[(`])/;
/** A test's declaration, or a part of what it asserts, wherever it is on the line. */
const TEST_PART = [
  /(?<![\w$.])(?:it|test|specify|suite|xit|xtest|fit)\s*(?:[(`<]|\.(?!describe\b|before|after)\w)|^\s*(?:it|test)\s*$/,
  /(?:\bawait\s+\w+|\bt)\.(?:test|it)\s*\(/,
  // A test under a name of the product's own, such as itSlow('x', …).
  /^\s*(?:it|test)[A-Z_]\w*(?:\(.*\))?\(\s*['"`]/,
  /\bdescribe(?:\.\w+)*\.(?:each|for)\b/,
  /\bexpect(?!ed)\w*|\bassert\w*|\bshould\b/i,
  /\.\s*(?:resolves|rejects|not)\b|\.\s*to(?:Be|Equal|Have|Throw|Match|Contain|Strict|Satisfy|Return|Resolve|Reject|Pass)\w*/,
];
const ANOTHER_TEST = TEST_PART.slice(0, 2).concat(/(?<![\w$.])describe\s*[.(]/);
/** What a test needs, not a test. Only when the whole of it is on the line. */
const IMPORT = /^\s*import\s[^;'"]*['"][^'"]+['"]\s*;?\s*$/;
const QUOTED = /(['"])(?:\\.|(?!\1)[^\\\n])*\1/y;
const TEMPLATE = /`(?:\\[\s\S]|[^`\\])*`/y;
const REGEX = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/y;
const CLOSER = /** @type {Record<string, string>} */ ({ '(': ')', '[': ']', '{': '}' });

/** @param {RegExp} sticky @param {string} text @param {number} at */
function matchAt(sticky, text, at) {
  sticky.lastIndex = at;
  return sticky.exec(text)?.[0] ?? '';
}

/** Whether a slash starts a regex, not a division or the end of a tag. @param {string} text @param {number} at @param {string} last */
const opensRegex = (text, at, last) =>
  '(,=:[!&|?{;'.includes(last) || /(?:=>|\breturn)\s*$/.test(text.slice(Math.max(0, at - 20), at));

/**
 * Where the bracket or template that opens at `open` closes: -1 when the text ends first, and
 * null when that can't be told. `inTemplate` gets the start of each line that is a template's text.
 * @param {string} text @param {number} open @param {Set<number>} inTemplate
 * @returns {number | null}
 */
function closeOf(text, open, inTemplate) {
  /** @type {string[]} */
  const stack = [];
  let last = '';
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (stack.at(-1) === '`') {
      if (c === '\n') inTemplate.add(i + 1);
      if (c === '\\') {
        if (text[i + 1] === '\n') inTemplate.add(i + 2);
        i += 1;
      } else if (c === '$' && text[i + 1] === '{') {
        stack.push('}');
        i += 1;
        last = '{';
      } else if (c === '`') {
        stack.pop();
        last = c;
        if (!stack.length) return i;
      }
      continue;
    }
    if (/\s/.test(c)) continue;
    // An apostrophe in a word, in JSX: no quote opens there.
    if (c === "'" && /\w/.test(text[i - 1] ?? '')) continue;
    if (c === "'" || c === '"') {
      const quoted = matchAt(QUOTED, text, i);
      if (!quoted) return null;
      i += quoted.length - 1;
    } else if (c === '`') {
      stack.push(c);
    } else if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      if (end < 0) break;
      i = end;
      continue;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return null;
      i = end + 1;
      continue;
    } else if (text.startsWith('*/', i)) {
      return null;
    } else if (c === '/' && text[i + 1] !== '>' && opensRegex(text, i, last)) {
      const regex = matchAt(REGEX, text, i);
      if (!regex) return null;
      i += regex.length - 1;
    } else if (CLOSER[c]) {
      stack.push(CLOSER[c]);
    } else if (')]}'.includes(c)) {
      if (stack.pop() !== c) return null;
      if (!stack.length) return i;
    }
    last = c;
  }
  // A template that the text doesn't close may be a stray backtick, which would hide all after it.
  return stack.includes('`') ? null : -1;
}

/**
 * The test that starts on a line: its name as written in the file, and its last line that the text
 * shows. `name` is null when it isn't plain text. `why` says what keeps it from being read, and then
 * `end` is -1.
 * @param {string[]} lines @param {number} at
 * @returns {{ name: string | null, end: number, why: string } | null}
 */
function testAt(lines, at) {
  const start = START.exec(lines[at]);
  if (!start) return null;
  const text = lines.slice(at).join('\n');
  /** @type {Set<number>} */
  const inTemplate = new Set();
  const noEnd = "where it ends can't be told";
  const unread = { name: null, end: -1, why: "its name can't be read" };
  let open = start[0].length;
  if (start[3]) {
    const table = closeOf(text, open, inTemplate);
    if (table === null || table < 0) return unread;
    open = table + 1 + (/^\s*/.exec(text.slice(table + 1))?.[0].length ?? 0);
  }
  if (text[open] !== '(') return unread;
  const from = open + 1 + (/^\s*/.exec(text.slice(open + 1))?.[0].length ?? 0);
  const written = matchAt(QUOTED, text, from) || matchAt(TEMPLATE, text, from);
  // A name that is put together from parts isn't the one that was approved.
  if (!written || !/^\s*,/.test(text.slice(from + written.length))) return unread;
  const name = written.slice(1, -1);
  const close = closeOf(text, open, inTemplate);
  if (close === null) return { name, end: -1, why: noEnd };
  const shown = close < 0 ? text : text.slice(0, close + 1);
  const end = at + shown.split('\n').length - 1;
  // Nothing else may share its last line.
  if (close >= 0 && !/^\s*[;,]?\s*(?:\/\/.*)?(?:\n|$)/.test(text.slice(close + 1)))
    return { name, end: -1, why: noEnd };
  // Its indentation must say the same as its brackets: a word in JSX can hide one of those.
  const indent = start[1].length;
  const ends = /\)\s*[;,]?\s*(?:\/\/.*)?$/;
  let offset = lines[at].length + 1;
  for (let i = at + 1; i <= end; i += 1) {
    const line = lines[i];
    const own = /** @type {RegExpExecArray} */ (/^\s*/.exec(line))[0].length;
    const closes = own === indent && /^[)\]}`]/.test(line.slice(own));
    const outside = line.trim() && own <= indent && !closes && !inTemplate.has(offset);
    // A line that closes the test, before the brackets do: a stray backtick hid it.
    if (outside || (closes && ends.test(line) && (close < 0 || i < end)))
      return { name, end: -1, why: noEnd };
    offset += line.length + 1;
  }
  const others = lines.slice(at + 1, end + 1).concat(lines[at].slice(start[0].length));
  if (others.some((line) => ANOTHER_TEST.some((re) => re.test(line))))
    return { name, end: -1, why: 'it has another test in it' };
  return { name, end, why: '' };
}

/** A name as the file has it, or as it reads. @param {string} written @param {string} name */
const isNamed = (written, name) =>
  written === name || written.replace(/\\(['"`\\])/g, '$1') === name;

/**
 * How often a text seems to declare a test with this name, also where testAt doesn't look: after
 * something else on its line, or after a table that it can't read.
 * @param {string} text @param {string} name
 */
function declared(text, name) {
  const plain = (/** @type {string} */ s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const forms = ["'", '"', '`'].flatMap((quote) => {
    const escaped = name.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`);
    return [name, escaped].map((form) => plain(`${quote}${form}${quote}`));
  });
  const start = String.raw`(?<![\w$.])(?:it|test)(?:[.(<\`][^\n]*?|\s*)|^\s*[)\]}\`](?:[^\n]*?[^\w\s])??\s*`;
  return [...text.matchAll(new RegExp(`(?:${start})\\(\\s*(?:${forms.join('|')})\\s*,`, 'gm'))]
    .length;
}

/**
 * The old side of a diff, as texts with the lines that go: the whole file if it's given, or else each
 * part that the diff shows. Null when the file isn't the one that the diff was made from.
 * @param {Hunk[]} hunks @param {string} [before]
 * @returns {{ lines: string[], gone: Set<number> }[] | null}
 */
function oldSides(hunks, before) {
  const sides = hunks.map(({ start, lines }) => {
    const old = lines.filter(({ kind }) => kind !== '+');
    const gone = old.flatMap(({ kind }, i) => (kind === '-' ? [i] : []));
    return { start: start - 1, lines: old.map(({ text }) => text), gone: new Set(gone) };
  });
  if (before === undefined) return sides;
  const whole = before.replace(/\r\n/g, '\n').split('\n');
  const gone = new Set();
  for (const side of sides) {
    if (side.lines.some((line, i) => whole[side.start + i] !== line)) return null;
    for (const i of side.gone) gone.add(side.start + i);
  }
  return [{ lines: whole, gone }];
}

/**
 * Why a change to one test file isn't shown to take something only from the named tests, or ''.
 * @param {Hunk[]} hunks
 * @param {string[]} names
 * @param {string | null} [before] the file as it was, null when it can't be read. Without it, only
 *   what the diff shows counts
 * @returns {string}
 */
export function removesOther(hunks, names, before) {
  if (before === null) return "the file as it was can't be read";
  const sides = oldSides(hunks, before);
  if (!sides) return "the file as it was isn't what the diff was made from";
  if (!sides.some(({ gone }) => gone.size)) return "the diff doesn't show its lines";
  const tests = sides.map(({ lines }) => lines.map((_, at) => testAt(lines, at)));
  const count = (/** @type {string} */ name) => {
    const read = tests.flat().filter((test) => test?.name != null && isNamed(test.name, name));
    const seen = sides.map(({ lines }) => declared(lines.join('\n'), name));
    return Math.max(
      read.length,
      seen.reduce((sum, n) => sum + n, 0),
    );
  };
  const twice = new Set(names.filter((name) => count(name) > 1));
  for (const [k, { lines, gone }] of sides.entries()) {
    /** @type {Set<number>} */
    const own = new Set();
    let why = '';
    for (const [at, line] of lines.entries()) {
      const test = tests[k][at];
      if (test) {
        const name = names.find((n) => test.name !== null && isNamed(test.name, n));
        const quoted = JSON.stringify(name);
        why = '';
        if (name !== undefined && twice.has(name))
          why = `the file has more than one test named ${quoted}, so which one was approved can't be told`;
        else if (name !== undefined && test.why) why = `the test ${quoted} can't go: ${test.why}`;
        else if (name !== undefined) for (let i = at; i <= test.end; i += 1) own.add(i);
      }
      if (!gone.has(at) || own.has(at) || IMPORT.test(line)) continue;
      if (TEST_PART.some((part) => part.test(line)))
        return why || `this line isn't shown to be in an approved test: ${line.trim()}`;
    }
  }
  return '';
}

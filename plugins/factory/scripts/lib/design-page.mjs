// @ts-check
// Reads one page of spec/design/: what in it runs or loads something, and its controls. The plugin has no HTML
// parser, so this reads tags as a browser does: quotes, comments and styles are known for what they are. Where a
// browser could read the text in another way, the page is refused, and not guessed at.

/**
 * @typedef {object} Tag
 * @property {string} name
 * @property {boolean} end
 * @property {Map<string, string>} attrs  lower-case names, decoded values. The first of a name counts
 * @property {Map<string, string>} unknown  the attributes with a named character that isn't decoded, and its name
 */
/** @typedef {Tag | { css: string } | { problem: string }} Piece */
/** @typedef {{ id: string, does: string }} PageControl */

/** HTML's and CSS's own white space. `\s` takes in more, such as the no-break space. */
const SPACE = /[\t\n\f\r ]/;
/** Elements whose text isn't markup. */
const RAW = new Set(['script', 'style', 'title', 'textarea']);
const VOID = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(' '),
);

/** Elements that a page can't have, and why. */
const REFUSED = new Map([
  ['script', 'it has a script. A page shows one state, and needs none'],
  [
    'noscript',
    "it has a <noscript>, which a browser reads in two ways. Leave it out: there's no script",
  ],
  ['link', 'it has a <link>, which loads another file. Put the styles in the page'],
  ['base', 'it has a <base>, which changes what every address means'],
  ...['iframe', 'frame', 'frameset', 'object', 'embed', 'applet'].map(
    (name) =>
      /** @type {[string, string]} */ ([name, `it has <${name}>, which loads another page`]),
  ),
  ...['xmp', 'plaintext', 'noembed', 'noframes'].map(
    (name) =>
      /** @type {[string, string]} */ ([name, `it has <${name}>, which isn't used any more`]),
  ),
]);

/** Attributes that a browser loads from by itself. */
const LOADS = new Set(
  'src imagesrcset poster data background lowsrc dynsrc manifest ping attributionsrc srcdoc'.split(
    ' ',
  ),
);
/** Attributes that are followed when a person acts. */
const FOLLOWED = new Set(['href', 'xlink:href', 'action', 'formaction']);
/** Attributes that are read as CSS, or can become it in an animation. */
const STYLED = new Set(
  'style fill stroke filter mask clip-path marker marker-start marker-mid marker-end cursor from to by values'.split(
    ' ',
  ),
);

/** An id that can stand in `<screen>.<id>`, and in a list with commas. @param {string} id */
export const isControlId = (id) => /^[a-z\d][\w-]*$/i.test(id);

/** What a person can press, fill in, choose or follow. */
const CONTROLS = new Set(['a', 'area', 'button', 'input', 'select', 'summary', 'textarea']);
const CONTROL_ROLES = new Set(
  (
    'button checkbox combobox link menuitem menuitemcheckbox menuitemradio option radio searchbox slider spinbutton ' +
    'switch tab textbox treeitem'
  ).split(' '),
);

/** Names of characters, in the capitals that they have. A page has no need of others where one could matter. */
const NAMED = new Map(
  Object.entries({
    ...{ amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>', quot: '"', QUOT: '"', apos: "'" },
    ...{ nbsp: '\u00a0', colon: ':', Tab: '\t', NewLine: '\n', lsquo: '\u2018', rsquo: '\u2019' },
    ...{ ldquo: '\u201c', rdquo: '\u201d', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026' },
  }),
);
/** Those that count without their semicolon, if no letter, digit or = comes after them. */
const BARE = /^(?:amp|lt|gt|quot|nbsp)$/i;

/**
 * An attribute's value, with the characters that its references stand for.
 * @param {string} text
 * @returns {{ value: string, unknown: string }} `unknown` is a named one that stays as it's written, or ''
 */
function decode(text) {
  let unknown = '';
  const value = text.replace(
    /&(?:#x([\da-f]+);?|#(\d+);?|([a-z][a-z\d]*)(;|(?!=)))/gi,
    (whole, hex, digits, name, end) => {
      if (name) {
        const char = NAMED.get(name);
        if (end && char === undefined) unknown ||= whole;
        return (end || BARE.test(name) ? char : undefined) ?? whole;
      }
      const code = hex ? parseInt(hex, 16) : Number(digits);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    },
  );
  return { value, unknown };
}

/**
 * The tags and the styles of a page, in order.
 * @param {string} html
 * @returns {Generator<Piece>}
 */
function* pieces(html) {
  // In a drawing a browser reads a style's text as markup, and in a list of choices it may too.
  let unsure = false;
  let at = 0;
  while ((at = html.indexOf('<', at)) >= 0) {
    if (html.startsWith('<!--', at)) {
      const close = /^<!--(?:-?>|[^]*?(?:--!?>|$))/.exec(html.slice(at));
      at += close?.[0].length ?? 4;
      continue;
    }
    if (html.startsWith('<![CDATA[', at)) {
      yield { problem: 'it has a CDATA section, which a browser reads in two ways. Leave it out' };
      return;
    }
    if (/^<(?:[!?]|\/[^a-z])/i.test(html.slice(at, at + 3))) {
      const close = html.indexOf('>', at + 2);
      if (close < 0) return;
      at = close + 1;
      continue;
    }
    if (!/^<\/?[a-z]/i.test(html.slice(at, at + 3))) {
      at += 1;
      continue;
    }
    const read = readTag(html, at);
    // A browser drops a tag that the text ends in.
    if (!read) return;
    at = read.next;
    yield read.tag;
    const { name, end } = read.tag;
    if (end) continue;
    if (['svg', 'math', 'select'].includes(name)) unsure = true;
    if (!RAW.has(name)) continue;
    const close = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi');
    close.lastIndex = at;
    const text = html.slice(at, close.exec(html)?.index ?? html.length);
    if (unsure && text.includes('<')) {
      yield {
        problem: `it has a < inside a <${name}> after an <svg>, <math> or <select>, which a browser may read as a tag. Write it as ${name === 'style' ? '%3C, or put the style before those' : '&lt;'}`,
      };
      return;
    }
    // In a drawing those would be decoded first. The & of a nested rule has no letter after it.
    const reference = unsure && name === 'style' && /&#?[a-z\d]+;?/i.exec(text)?.[0];
    if (reference) {
      yield {
        problem: `it has ${reference} inside a <style> after an <svg>, <math> or <select>, which a browser may read as another character. Write the character itself, or put the style before those`,
      };
    }
    if (name === 'style') yield { css: text };
    at += text.length;
  }
}

/**
 * The tag at `<`, or null when the text ends first.
 * @param {string} html @param {number} at
 * @returns {{ tag: Tag, next: number } | null}
 */
function readTag(html, at) {
  const end = html[at + 1] === '/';
  let next = at + (end ? 2 : 1);
  const until = (/** @type {RegExp} */ stop) => {
    const from = next;
    while (next < html.length && !stop.test(html[next])) next += 1;
    return html.slice(from, next);
  };
  const name = until(/[\t\n\f\r />]/).toLowerCase();
  /** @type {Map<string, string>} */
  const attrs = new Map();
  /** @type {Map<string, string>} */
  const unknown = new Map();
  while (next < html.length) {
    until(/[^\t\n\f\r /]/);
    if (html[next] === '>') return { tag: { name, end, attrs, unknown }, next: next + 1 };
    const from = next;
    // A name may start with an = sign.
    next += 1;
    until(/[\t\n\f\r />=]/);
    const attr = html.slice(from, next).toLowerCase();
    until(/[^\t\n\f\r ]/);
    let value = '';
    if (html[next] === '=') {
      next += 1;
      until(/[^\t\n\f\r ]/);
      const quote = html[next];
      if (quote === '"' || quote === "'") {
        next += 1;
        value = until(quote === '"' ? /"/ : /'/);
        next += 1;
      } else value = until(/[\t\n\f\r >]/);
    }
    if (attrs.has(attr)) continue;
    const decoded = decode(value);
    attrs.set(attr, decoded.value);
    if (decoded.unknown) unknown.set(attr, decoded.unknown);
  }
  return null;
}

const isData = (/** @type {string} */ address) => /^[\t\n\f\r ]*data:/i.test(address);
const isInside = (/** @type {string} */ address) => /^[\t\n\f\r ]*#/.test(address);
const short = (/** @type {string} */ text) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
};

/**
 * What CSS loads from another place.
 * @param {string} css
 * @returns {string[]} problems
 */
function cssProblems(css) {
  /** @type {string[]} */
  const problems = [];
  let at = 0;
  /** One character, or the one that an escape stands for. */
  const take = () => {
    if (css[at] !== '\\') return css[at++];
    const escaped = /^\\(?:([\da-f]{1,6})(?:\r\n|[\t\n\f\r ])?|(\r\n|[^]))/i.exec(
      css.slice(at, at + 9),
    );
    if (!escaped) return css[at++];
    at += escaped[0].length;
    if (!escaped[1]) return /[\n\f\r]/.test(escaped[2]) ? '' : escaped[2];
    const code = parseInt(escaped[1], 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  };
  /** The text up to a quote, which a line's end closes too. @param {string} quote */
  const string = (quote) => {
    let text = '';
    at += 1;
    while (at < css.length && css[at] !== quote && !/[\n\f\r]/.test(css[at])) text += take();
    at += 1;
    return text;
  };
  while (at < css.length) {
    if (css.startsWith('/*', at)) {
      const close = css.indexOf('*/', at + 2);
      at = close < 0 ? css.length : close + 2;
      continue;
    }
    if (css[at] === '"' || css[at] === "'") {
      string(css[at]);
      continue;
    }
    if (!/[\w\\@\-\u0080-\uffff]/.test(css[at])) {
      at += 1;
      continue;
    }
    let word = css[at] === '@' ? css[at++] : '';
    while (at < css.length && /[\w\\\-\u0080-\uffff]/.test(css[at])) word += take();
    word = word.toLowerCase();
    if (word === '@import') problems.push('its styles have an @import, which loads another file');
    if (css[at] !== '(') continue;
    if (['image-set', '-webkit-image-set', 'image', 'src'].includes(word))
      problems.push(
        `its styles use ${word}(), which can load a file. Use url() with the data in it`,
      );
    if (word !== 'url') continue;
    at += 1;
    while (at < css.length && SPACE.test(css[at])) at += 1;
    let address = '';
    if (css[at] === '"' || css[at] === "'") address = string(css[at]);
    else while (at < css.length && css[at] !== ')') address += take();
    if (!isData(address) && !isInside(address))
      problems.push(`its styles load "${short(address)}". Put it in the page as data`);
  }
  return problems;
}

/** Whether every picture of a srcset is in the page. @param {string} value */
function isDataSet(value) {
  let sized = false;
  return value
    .split(/[\t\n\f\r ]+/)
    .filter((part) => part && part !== ',')
    .every((part) => {
      const size = sized && /^[\d.]+[wxh],?$/.test(part);
      sized = isData(part) && !part.endsWith(',');
      return size || isData(part);
    });
}

/** Whether an attribute's value can load or run something. @param {string} attr */
const isChecked = (attr) =>
  [LOADS, FOLLOWED, STYLED].some((set) => set.has(attr)) ||
  ['srcset', 'http-equiv', 'attributename'].includes(attr);

/**
 * What a tag runs or loads.
 * @param {Tag} tag
 * @returns {string[]} problems
 */
function tagProblems({ name, attrs, unknown }) {
  const refused = REFUSED.get(name);
  if (refused) return [refused];
  /** @type {string[]} */
  const problems = [];
  if (name === 'meta' && /^\s*refresh\s*$/i.test(attrs.get('http-equiv') ?? ''))
    problems.push('it has a <meta> that goes to another page');
  for (const [attr, reference] of unknown)
    if (isChecked(attr))
      problems.push(
        `its <${name}> has ${reference} in its ${attr}, and what that stands for isn't known here. Write the character itself`,
      );
  for (const [attr, value] of attrs) {
    const what = `its <${name}> has ${attr}="${short(value)}"`;
    if (attr.startsWith('on')) problems.push(`its <${name}> has ${attr}, which is a script`);
    else if (LOADS.has(attr) ? !isData(value) : attr === 'srcset' && !isDataSet(value))
      problems.push(`${what}, which loads something. Put it in the page as data`);
    else if (FOLLOWED.has(attr)) {
      // A browser leaves spaces and control characters out before it reads the address.
      const address = [...value].filter((char) => char > ' ').join('');
      if (/^(?:java|vb)script:/i.test(address)) problems.push(`${what}, which is a script`);
      // Elsewhere an href is loaded, as in <use> and <image>.
      else if (attr.endsWith('href') && !['a', 'area'].includes(name)) {
        if (!isData(value) && !isInside(value))
          problems.push(`${what}, which loads something. Put it in the page`);
      }
    } else if (attr === 'attributename' && /href|^\s*(?:on|src)/i.test(value))
      problems.push(`${what}, which can change an address into a script`);
    else if (STYLED.has(attr)) problems.push(...cssProblems(value).map((p) => `${p} (<${name}>)`));
  }
  return problems;
}

/** @param {Tag} tag */
function isControl({ name, attrs }) {
  if (attrs.has('data-control') || attrs.has('data-does')) return true;
  if (name === 'input' && /^hidden$/i.test(attrs.get('type') ?? '')) return false;
  // Without an address there's nothing to follow.
  const followed = !['a', 'area'].includes(name) || attrs.has('href') || attrs.has('xlink:href');
  if (CONTROLS.has(name) && followed) return true;
  const roles = (attrs.get('role') ?? '').toLowerCase().split(/\s+/);
  if (roles.some((role) => CONTROL_ROLES.has(role))) return true;
  return attrs.has('contenteditable') && !/^\s*false\s*$/i.test(attrs.get('contenteditable') ?? '');
}

/**
 * What a page loads or runs, its controls in order, and what is wrong with those. One that is there more than once
 * is in the list as often. Those of the site, inside an element with data-site, aren't.
 * @param {string} html
 */
export function readPage(html) {
  /** @type {Set<string>} */
  const unsafe = new Set();
  /** @type {Set<string>} */
  const faults = new Set();
  /** @type {PageControl[]} */
  const controls = [];
  /** @type {{ name: string, site: boolean }[]} */
  const open = [];
  let site = false;
  const notClosed = (/** @type {string} */ name) =>
    faults.add(
      `its <${name} data-site> isn't closed where it should be, so it can't be told what belongs to the site`,
    );
  for (const piece of pieces(html)) {
    if ('problem' in piece) unsafe.add(piece.problem);
    else if ('css' in piece) for (const problem of cssProblems(piece.css)) unsafe.add(problem);
    else if (piece.end) {
      const from = open.findLastIndex(({ name }) => name === piece.name);
      if (from < 0) continue;
      for (const left of open.splice(from).slice(1)) if (left.site) notClosed(left.name);
    } else {
      for (const problem of tagProblems(piece)) unsafe.add(problem);
      const { name, attrs } = piece;
      const sites = attrs.has('data-site');
      site ||= sites;
      const ignored = sites || open.some((one) => one.site);
      if (!VOID.has(name)) open.push({ name, site: sites });
      if (ignored || !isControl(piece)) continue;
      const id = attrs.get('data-control')?.trim() ?? '';
      const does = attrs.get('data-does')?.replace(/\s+/g, ' ').trim() ?? '';
      const label = ['aria-label', 'name', 'type', 'href', 'id', 'class'].find((a) => attrs.get(a));
      const which = id
        ? `its control "${short(id)}"`
        : `its <${name}${label ? ` ${label}="${short(attrs.get(label) ?? '')}"` : ''}>`;
      if (!id) faults.add(`${which} has no data-control, the id that the control goes by`);
      else if (!isControlId(id))
        faults.add(`${which} must have an id of letters, digits and hyphens`);
      if (!does) faults.add(`${which} has no data-does, which says what it does in plain words`);
      if (isControlId(id) && does) controls.push({ id, does });
    }
  }
  for (const left of open)
    if (left.site && !['html', 'body'].includes(left.name)) notClosed(left.name);
  return { unsafe: [...unsafe], faults: [...faults], controls, site };
}

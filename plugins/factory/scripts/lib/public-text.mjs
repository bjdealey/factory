// @ts-check
// Product repos are public, and their Railway addresses are account-specific: no issue, PR or
// comment the factory writes names one (CP7). Railway's generated domains look like
// <service>-<environment>-<hash>.up.railway.app, so the environment says which variable it is.

// Also with a Markdown `_` right after it, or with its dots escaped as in a regular expression.
const RAILWAY_HOST =
  /(?:https?:\\?\/\\?\/)?([a-z0-9-]{1,63})\\*\.up\\*\.railway\\*\.app(?![a-z0-9])/gi;

/**
 * The text with each Railway address swapped for the repo variable that holds it: `$STAGING_URL`
 * or `$PRODUCTION_URL` (`export STAGING_URL=$(gh variable get STAGING_URL)` sets it), or
 * `<a Railway URL>` when the address names neither environment.
 * @param {string} text
 * @returns {string}
 */
export function redactRailwayUrls(text) {
  return text.replace(RAILWAY_HOST, (_, /** @type {string} */ host) => {
    const name = host.toLowerCase();
    if (name.includes('staging')) return '$STAGING_URL';
    if (name.includes('production')) return '$PRODUCTION_URL';
    return '<a Railway URL>';
  });
}

/**
 * A product's own words, such as a screen's title, with nothing in them that GitHub acts on: an @name would notify a
 * stranger, and #1 or an issue's address would link another issue. A character without a width after the sign stops
 * that, and reads the same. An HTML entity wouldn't: GitHub looks at the finished page.
 * @param {string} text
 */
export const quietText = (text) =>
  text.replace(/@(?=\w)|#(?=\d)|\bGH-(?=\d)|\bgithub(?=\.com\/)/gi, (sign) => `${sign}\u200b`);

/**
 * The words of a page, or of a tester who quotes one, on one line of an issue or a PR: nothing in them that GitHub acts on,
 * no HTML, such as a comment that hides what comes after it, and no picture that loads.
 * @param {string} text
 */
export const harmlessText = (text) =>
  quietText(text.replace(/\s+/g, ' ').trim())
    .replaceAll('<', '&lt;')
    .replace(/!(?=\[)/g, '!\u200b');

const TEXT_FLAGS = new Set(['--title', '-t', '--body', '-b', '--comment', '-c']);

/**
 * For a `gh issue ...` or `gh pr ...` call, which writes public text, the arguments and stdin with
 * Railway addresses swapped out, given as `--title x` or `--title=x`. A `--body-file` other than
 * stdin is gh's to read, so pass its text as stdin instead, as scripts/gh.mjs does. Any other call is returned as it is: `gh variable set
 * STAGING_URL --body <url>` must keep its URL.
 * @param {string[]} args
 * @param {string | undefined} input
 * @returns {{ args: string[], input: string | undefined }}
 */
export function publicGhText(args, input) {
  if (args[0] !== 'issue' && args[0] !== 'pr') return { args, input };
  return {
    args: args.map((arg, i) =>
      TEXT_FLAGS.has(args[i - 1]) || TEXT_FLAGS.has(arg.split('=')[0])
        ? redactRailwayUrls(arg)
        : arg,
    ),
    input: input === undefined ? undefined : redactRailwayUrls(input),
  };
}

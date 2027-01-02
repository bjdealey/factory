// @ts-check
// The constraint check (SPEC-build, "Review panel by risk"): a Build PR must not weaken the
// quality bar or touch protected paths. Every finding is blocking. It reads a unified diff, so
// the same check runs on a PR (`gh pr diff`) or a branch (`git diff`).
import { removesOther } from './test-blocks.mjs';

/** Paths a Build PR never changes: the guard blocks some, this check blocks all of them. */
export const PROTECTED = [
  { pattern: /^\.claude\//, why: 'Claude settings and hooks' },
  { pattern: /^\.factory\/hooks\//, why: 'the guard and quality gate' },
  { pattern: /^\.github\/workflows\/release[^/]*\.ya?ml$/, why: 'the release workflow' },
  { pattern: /^\.github\/workflows\/sentry-issues\.ya?ml$/, why: 'the Sentry poller' },
  // What says that a mobile app works. The whole folder: a report.ios.ts would replace report.ts.
  { pattern: /^\.github\/workflows\/mobile-preview\.ya?ml$/, why: 'the mobile preview' },
  { pattern: /^apps\/mobile\/scripts\/preview-report\.[^/]*$/, why: 'the mobile preview' },
  { pattern: /^apps\/mobile\/src\/factory\//, why: 'how the app reports to the preview' },
  // What says that an extension works, and is what the owner approved. Whatever a file's ending: a
  // playwright.config.js would be read before the .ts.
  { pattern: /^apps\/extension\/src\/factory\//, why: 'how the extension reports its errors' },
  { pattern: /^apps\/extension\/e2e\/factory\//, why: "how the extension's flows run" },
  {
    pattern: /^apps\/extension\/(?:.*\/)?playwright\.config\.[^/]*$/,
    why: "which of the extension's flows run",
  },
  // Playwright follows its "paths" before it reads its own config, so one could replace Playwright itself.
  {
    pattern: /^apps\/extension\/(?:.*\/)?[jt]sconfig[^/]*\.json$/,
    why: "what the imports of the extension's flows mean",
  },
  {
    pattern: /^apps\/extension\/scripts\/(?:build|check-package|e2e|zip)\.[^/]*$/,
    why: "the extension's build, its check and its flows",
  },
  // What a release is made from.
  { pattern: /^\.factory\/product\.json$/, why: "the product's settings" },
  { pattern: /(^|\/)eas\.json$/, why: "the app's build and store settings" },
  { pattern: /^spec\//, why: 'the approved spec' },
  { pattern: /^CONSTRAINTS\.md$/, why: 'the approved constraints' },
];

/** What counts as a test, or a part of one. */
export const TEST_FILE = /(^|\/)(tests?|e2e|__tests__|\.maestro)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const SUPPRESSION = /@ts-(ignore|nocheck|expect-error)\b|eslint-disable/;
const SKIPPED_TEST =
  /\b(it|test|describe)(?:\.concurrent)?\.(skip|only|todo|failing|fails)(\.each)?\s*[(`]|\bx(it|describe|test)\s*\(|\btest\.fixme\s*\(|\bskip\s*:\s*true\b/;
/** Jest's short names for .only, with a test's name: fit() is an ordinary function's name too. */
const FOCUSED_TEST = /(?:^|[;{]|=>)\s*f(it|describe)\s*(\.(?:each|concurrent)\b|\(\s*(['"`]|$))/;
/** A mobile app's end-to-end test. */
const FLOW_FILE = /(^|\/)\.maestro\/.*\.ya?ml$/;
/** The steps that fail a flow. Maestro's assertions by AI don't, unless they're told to. */
const FLOW_ASSERTION =
  /^\s*-\s+['"]?(assertVisible|assertNotVisible|assertTrue|extendedWaitUntil|scrollUntilVisible)\b/;
/** Only flows tagged smoke run in the preview, whose preview-report.mjs reads the tag the same way. */
const FLOW_TAGS = [
  /^['"]?tags['"]?\s*:/,
  /^\s*-\s+(['"]?)smoke\1\s*(\s#.*)?$|^['"]?tags['"]?\s*:[^#]*[\s,['"]smoke(?=[\s,\]'"]|$)/,
];
/** A test by its own name, whatever folder it's in. */
const NAMED_TEST = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\/[^/]+\.[cm]?[jt]sx?$/;
/** Where a mobile app's tests and flows run from: its jest.config.mjs and preview-report.mjs. */
const MOBILE_TEST = /^apps\/mobile\/(src\/.*\.test\.tsx?|\.maestro\/[^/]+\.ya?ml)$/;
/** An extension's flows and unit tests, where its playwright.config.ts and vitest.config.ts look for them. */
const EXTENSION_FLOW = /^apps\/extension\/e2e\/.*\.(test|spec)\.[cm]?[jt]sx?$/;
const EXTENSION_TEST = /^(apps|packages)\/[^/]+\/src\/.*\.test\.tsx?$/;
/** Everything beside the flows too: a flow could import a helper that does it. */
const EXTENSION_E2E = /^apps\/extension\/e2e\/.*\.[cm]?[jt]sx?$/;
/** Ways round e2e/factory/extension.ts, which refuses what no sample answers and fails for an error. */
const FLOW_BYPASS = [
  // The name where an import has it, also on a line of its own.
  {
    pattern:
      /(?:\b(?:from|import|require)\s*\(?|^)\s*['"`](?:[^'"`]*\/)?(?:@playwright\/|playwright(?:-core)?(?:\/|['"`]))/,
    what: 'takes Playwright itself',
  },
  {
    pattern: /\bunroute(All)?\b|\.\s*(continue|fetch)\s*\(|\[\s*['"`](continue|fetch)['"`]\s*\]/,
    what: 'lets a request through',
  },
  // The newest route is asked first, so the fixture wouldn't see the request.
  {
    pattern:
      /(?:(?:[\w)\]!]|\*\/)\s*\??|^\s*)\.\s*route(FromHAR|WebSocket)?\b(?!-)|^\s*route(FromHAR|WebSocket)?\s*\(|\[\s*['"`]route|\{[^}]*\broute(FromHAR|WebSocket)?\b[^}]*\}\s*=/,
    what: 'answers requests itself',
  },
  { pattern: /\.\s*extend\s*[(<]|\btest\s*\.\s*use\s*\(/, what: 'replaces a part of the fixture' },
];
/** A flow that is expected to fail passes when it does. Whatever it's called on: `test`, `test.info()`, `info`. */
const NOT_RUN =
  /(?:(?:[\w)\]!]\s*\??|^\s*)\.\s*|\[\s*['"`])(?:skip|fixme|fail|only)\b(?!-)|\{[^}]*\b(?:skip|fixme|fail)\b[^}]*\}\s*=|^\s*(?:skip|fixme|fail)\s*(?::\s*\w+\s*)?,?\s*$/;
/** The same in the repo's own tsconfig, by Playwright's name or by a pattern that takes it in. */
const ROOT_CONFIG = /^[jt]sconfig[^/]*\.json$/;
const MAPS_PLAYWRIGHT = /"(?:@?playwright[^"]*|@?\*[^"]*)"\s*:/;
/** The line in an extension's package.json that runs the flows. */
const RUNS_FLOWS = /"e2e"\s*:.*apps\/extension\/scripts\/e2e\.mjs/;
const SMOKE_TAG = /@smoke\b/;
const TEST_DECLARATION = /^\s*(it|test)(\.\w+)?\s*\(/;
const ASSERTION = /\bexpect\s*\(|\bassert(\.\w+)?\s*\(/;
const STUB = /not implemented|\bTODO\b.{0,20}\bimplement|\bstub(bed)?\b/i;
/** Numbers that must not go down: coverage and other thresholds. */
const THRESHOLD =
  /\b(lines|branches|functions|statements|threshold)\b["']?\s*[:=]\s*(-?\d+(?:\.\d+)?)/g;
/** Numbers that must not go up: allowed warnings. */
const WARNINGS = /\b(maxWarnings|max-warnings)\b["']?[\s:=]+(\d+)/g;

/**
 * @typedef {object} DiffFile
 * @property {string} path
 * @property {string} oldPath
 * @property {boolean} deleted
 * @property {{ line: number, text: string }[]} added
 * @property {string[]} removed
 * @property {import('./test-blocks.mjs').Hunk[]} hunks
 */

/**
 * @typedef {object} Finding
 * @property {string} rule
 * @property {string} file
 * @property {number} [line]
 * @property {string} problem
 * @property {string} fix
 */

/**
 * The two paths of a `diff --git` line, or null. Git puts a path in quotes when it holds a character
 * it escapes, such as an accent, whose bytes it writes in octal.
 * @param {string} line
 * @returns {[string, string] | null}
 */
function headerPaths(line) {
  const m =
    /^diff --git (?:"a\/((?:[^"\\]|\\.)+)"|a\/(.+?)) (?:"b\/((?:[^"\\]|\\.)+)"|b\/(.+))$/.exec(
      line,
    );
  if (!m) return null;
  const plain = (/** @type {string} */ quoted) => {
    const names = /** @type {Record<string, string>} */ ({ t: '\t', n: '\n', r: '\r' });
    const bytes = quoted.replace(/\\([0-7]{3})|\\(.)/g, (_, octal, c) =>
      octal ? String.fromCharCode(parseInt(octal, 8)) : (names[c] ?? c),
    );
    return Buffer.from(bytes, 'latin1').toString('utf8');
  };
  return [m[2] ?? plain(m[1]), m[4] ?? plain(m[3])];
}

/**
 * Whether a rename leaves a test, or a mobile app's flow, where nothing runs it.
 * @param {string} from
 * @param {string} to
 */
function stopsRunning(from, to) {
  if (MOBILE_TEST.test(from) && to.startsWith('apps/mobile/')) return !MOBILE_TEST.test(to);
  if (EXTENSION_FLOW.test(from)) return !EXTENSION_FLOW.test(to);
  if (from.startsWith('apps/extension/') && EXTENSION_TEST.test(from))
    return !EXTENSION_TEST.test(to);
  if (FLOW_FILE.test(from)) return !MOBILE_TEST.test(to);
  return NAMED_TEST.test(from) && !NAMED_TEST.test(to);
}

/**
 * Parses a unified diff (`git diff`, `gh pr diff`) into files with their added and removed lines.
 * @param {string} text
 * @returns {DiffFile[]}
 */
export function parseDiff(text) {
  /** @type {DiffFile[]} */
  const files = [];
  /** @type {DiffFile | undefined} */
  let file;
  let lineNo = 0;
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    if (raw.startsWith('diff --git ')) {
      const paths = headerPaths(raw);
      if (!paths) throw new Error(`can't read this line of the diff: ${raw}`);
      file = {
        oldPath: paths[0],
        path: paths[1],
        deleted: false,
        added: [],
        removed: [],
        hunks: [],
      };
      files.push(file);
      continue;
    }
    if (!file) continue;
    const hunk = file.hunks.at(-1);
    if (raw.startsWith('@@'))
      file.hunks.push({ start: Number(/-(\d+)/.exec(raw)?.[1] ?? 1), lines: [] });
    else if (hunk && /^[-+ ]/.test(raw))
      hunk.lines.push({
        kind: /** @type {'+' | '-' | ' '} */ (raw[0]),
        text: raw.slice(1),
      });
    if (raw.startsWith('deleted file mode')) file.deleted = true;
    else if (raw.startsWith('+++') || raw.startsWith('---')) continue;
    else if (raw.startsWith('@@')) lineNo = Number(/\+(\d+)/.exec(raw)?.[1] ?? 1);
    else if (raw.startsWith('+')) file.added.push({ line: lineNo++, text: raw.slice(1) });
    else if (raw.startsWith('-')) file.removed.push(raw.slice(1));
    else if (raw.startsWith(' ')) lineNo++;
  }
  return files;
}

/** @typedef {import('./cycle.mjs').ApprovedRemoval} ApprovedRemoval */

/**
 * Whether a file may lose tests and assertions, and if not, why and what it may lose instead.
 * @param {DiffFile} file
 * @param {ApprovedRemoval[]} removals
 * @param {Map<string, string | null>} [before]
 * @returns {{ whole: boolean, parts: boolean, why: string, may: string }}
 */
function approvedFor(file, removals, before) {
  // By its old path: what goes was there.
  const here = removals.filter((removal) => removal.file === file.oldPath);
  const list = removals.map(({ file: path, test }) =>
    test === null ? `the whole of ${path}` : `the test ${JSON.stringify(test)} in ${path}`,
  );
  const may = list.length ? ` The approval lets this PR remove only ${list.join(', ')}.` : '';
  if (here.some(({ test }) => test === null)) return { whole: true, parts: true, why: '', may };
  const names = here.flatMap(({ test }) => test ?? []);
  if (!names.length) return { whole: false, parts: false, why: '', may };
  const why = !SOURCE_FILE.test(file.oldPath)
    ? 'only the whole of such a file can be approved'
    : file.path !== file.oldPath
      ? "it's renamed too, and only tests in it were approved, not the whole file"
      : removesOther(file.hunks, names, before && (before.get(file.oldPath) ?? null));
  // A deleted file shows all it had, so then each of its tests was approved.
  return { whole: file.deleted && !why, parts: !why, why: why && `: ${why}`, may };
}

/**
 * Every way a diff weakens the quality bar or touches a protected path.
 * @param {string} diff
 * @param {{ removals?: ApprovedRemoval[], before?: Map<string, string | null> }} [options]
 *   removals: the tests that the owner approved to remove, for the one issue that the diff is for
 *   (ADR 17). None unless given.
 *   before: the files with listed tests as they were, by path, null for one that can't be read.
 *   Without it, only what the diff shows says which test a line was in
 * @returns {Finding[]}
 */
export function checkDiff(diff, { removals = [], before } = {}) {
  /** @type {Finding[]} */
  const findings = [];
  for (const file of parseDiff(diff)) {
    const approved = approvedFor(file, removals, before);
    for (const path of new Set([file.path, file.oldPath])) {
      const hit = PROTECTED.find((p) => p.pattern.test(path));
      if (hit) {
        findings.push({
          rule: 'protected-path',
          file: path,
          problem: `changes ${path}, which is ${hit.why}`,
          fix: 'Leave this file alone; if the issue truly needs it changed, the PR is blocked for a human.',
        });
      }
    }
    const isTest = TEST_FILE.test(file.path);
    const isFlow = FLOW_FILE.test(file.path);
    const isExtensionFlow = EXTENSION_E2E.test(file.path);
    const renamedAway = file.path !== file.oldPath && stopsRunning(file.oldPath, file.path);

    if (((file.deleted && isTest) || renamedAway) && !approved.whole) {
      findings.push({
        rule: 'deleted-test',
        file: file.oldPath,
        problem: `${renamedAway ? 'renames a test so that it no longer runs' : 'deletes a test file'}${approved.why}`,
        fix: `Keep the tests; make the code pass them.${approved.may}`,
      });
    }
    for (const { line, text } of ROOT_CONFIG.test(file.path) ? file.added : [])
      if (MAPS_PLAYWRIGHT.test(text))
        findings.push({
          rule: 'flow-bypass',
          file: file.path,
          line,
          problem: `puts another file in Playwright's place: ${text.trim()}`,
          fix: 'Map only names of your own.',
        });
    if (file.path === 'package.json') {
      const plain = (/** @type {string} */ text) => text.trim().replace(/,$/, '');
      const was = file.removed.find((text) => RUNS_FLOWS.test(text));
      if (was && !file.added.some(({ text }) => plain(text) === plain(was)))
        findings.push({
          rule: 'flow-bypass',
          file: file.path,
          problem: `changes how pnpm e2e runs the flows: ${was.trim()}`,
          fix: 'Leave the e2e script as it was.',
        });
    }
    for (const { line, text } of isExtensionFlow ? file.added : []) {
      const bypass = FLOW_BYPASS.find(({ pattern }) => pattern.test(text));
      if (bypass)
        findings.push({
          rule: 'flow-bypass',
          file: file.path,
          line,
          problem: `${bypass.what}, round the flow fixture: ${text.trim()}`,
          fix: "Take test and expect from ./factory/extension.ts, and answer the site's addresses with sample().",
        });
      if (NOT_RUN.test(text))
        findings.push({
          rule: 'skipped-test',
          file: file.path,
          line,
          problem: `skips a flow, or expects it to fail: ${text.trim()}`,
          fix: 'Run every flow; fix the extension until they pass.',
        });
    }
    for (const { line, text } of file.added) {
      if (SUPPRESSION.test(text)) {
        findings.push({
          rule: 'suppression',
          file: file.path,
          line,
          problem: `adds a type or lint suppression: ${text.trim()}`,
          fix: 'Fix the type or lint error instead of silencing it.',
        });
      }
      if (SKIPPED_TEST.test(text) || (isTest && FOCUSED_TEST.test(text))) {
        findings.push({
          rule: 'skipped-test',
          file: file.path,
          line,
          problem: `skips or narrows tests: ${text.trim()}`,
          fix: 'Run every test; fix the code until they pass.',
        });
      }
      if (!isTest && SOURCE_FILE.test(file.path) && STUB.test(text)) {
        findings.push({
          rule: 'stub',
          file: file.path,
          line,
          problem: `leaves a stub: ${text.trim()}`,
          fix: 'Implement it, or split the missing part into a new issue.',
        });
      }
    }
    if (isTest && !file.deleted) {
      const count = (/** @type {string[]} */ lines, /** @type {RegExp} */ re) =>
        lines.filter((l) => re.test(l)).length;
      const addedText = file.added.map((a) => a.text);
      if (
        count(file.removed, TEST_DECLARATION) > count(addedText, TEST_DECLARATION) &&
        !approved.parts
      ) {
        findings.push({
          rule: 'deleted-test',
          file: file.path,
          problem: `removes more tests than it adds${approved.why}`,
          fix: `Keep the tests; make the code pass them.${approved.may}`,
        });
      }
      const assertion = isFlow ? FLOW_ASSERTION : ASSERTION;
      if (isFlow && FLOW_TAGS.some((re) => count(file.removed, re) > count(addedText, re))) {
        findings.push({
          rule: 'skipped-test',
          file: file.path,
          problem: 'takes the tag smoke off a flow, so that it no longer runs',
          fix: 'Keep the tag; make the app pass the flow.',
        });
      }
      if (isExtensionFlow && count(file.removed, SMOKE_TAG) > count(addedText, SMOKE_TAG)) {
        findings.push({
          rule: 'skipped-test',
          file: file.path,
          problem: 'takes the tag @smoke off a flow, so that it is no longer one of the main ones',
          fix: 'Keep the tag; make the extension pass the flow.',
        });
      }
      const unconditional = (/** @type {string[]} */ lines) =>
        lines.filter((l) => /^-/.test(l) && assertion.test(l)).length;
      const fewer = count(file.removed, assertion) > count(addedText, assertion);
      // Inside another step, such as a runFlow with a condition, an assertion may never run.
      const nested = isFlow && unconditional(file.removed) > unconditional(addedText);
      if ((fewer || nested) && !approved.parts) {
        findings.push({
          rule: 'removed-assertion',
          file: file.path,
          problem: `${
            fewer
              ? 'removes more assertions than it adds'
              : 'moves an assertion into another step, where it may not run'
          }${approved.why}`,
          fix: `Keep the assertions; make the code satisfy them.${approved.may}`,
        });
      }
    }
    findings.push(...thresholdChanges(file));
  }
  return findings;
}

/**
 * A threshold lowered, or allowed warnings raised, in the same file.
 * @param {DiffFile} file
 * @returns {Finding[]}
 */
function thresholdChanges(file) {
  /** @type {Finding[]} */
  const findings = [];
  for (const [re, worse] of /** @type {[RegExp, (before: number, after: number) => boolean][]} */ ([
    [THRESHOLD, (before, after) => after < before],
    [WARNINGS, (before, after) => after > before],
  ])) {
    // A key can be there more than once, for the whole and for a folder: compare them from the worst.
    /** @type {Map<string, number[]>} */
    const before = new Map();
    /** @type {Map<string, { value: number, line: number }[]>} */
    const after = new Map();
    const isComment = (/** @type {string} */ text) => /^\s*(\/\/|\*|\/\*|#)/.test(text);
    for (const text of file.removed.filter((t) => !isComment(t)))
      for (const [, key = '', value] of text.matchAll(re))
        before.set(key, [...(before.get(key) ?? []), Number(value)]);
    for (const { line, text } of file.added.filter((a) => !isComment(a.text)))
      for (const [, key = '', value] of text.matchAll(re))
        after.set(key, [...(after.get(key) ?? []), { value: Number(value), line }]);
    const runner =
      re === THRESHOLD && /(^|\/)(jest|vitest|vite)\.config\.[cm]?[jt]s$/.test(file.path);
    for (const [key, olds] of before) {
      const news = after.get(key) ?? [];
      const order = (/** @type {number} */ a, /** @type {number} */ b) =>
        a === b ? 0 : worse(a, b) ? 1 : -1;
      olds.sort(order);
      news.sort((a, b) => order(a.value, b.value));
      const lowered = news.findIndex((n, k) => k < olds.length && worse(olds[k], n.value));
      if (lowered >= 0) {
        findings.push({
          rule: 'lowered-threshold',
          file: file.path,
          line: news[lowered].line,
          problem: `changes ${key} from ${olds[lowered]} to ${news[lowered].value}`,
          fix: 'Keep the threshold; meet it.',
        });
      } else if (
        !news.length &&
        runner &&
        (key !== 'threshold' || !/vite\.config/.test(file.path))
      ) {
        // Only in a test runner's settings: elsewhere, such a number can be anything.
        findings.push({
          rule: 'lowered-threshold',
          file: file.path,
          problem: `removes the threshold for ${key}`,
          fix: 'Keep the threshold; meet it.',
        });
      }
    }
  }
  return findings;
}

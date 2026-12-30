// @ts-check
// The constraint check (SPEC-build, "Review panel by risk"): a Build PR must not weaken the
// quality bar or touch protected paths. Every finding is blocking. It reads a unified diff, so
// the same check runs on a PR (`gh pr diff`) or a branch (`git diff`).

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
  // What a release is made from.
  { pattern: /^\.factory\/product\.json$/, why: "the product's settings" },
  { pattern: /(^|\/)eas\.json$/, why: "the app's build and store settings" },
  { pattern: /^spec\//, why: 'the approved spec' },
  { pattern: /^CONSTRAINTS\.md$/, why: 'the approved constraints' },
];

const TEST_FILE = /(^|\/)(tests?|e2e|__tests__|\.maestro)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const SUPPRESSION = /@ts-(ignore|nocheck|expect-error)\b|eslint-disable/;
const SKIPPED_TEST =
  /\b(it|test|describe)\.(skip|only|todo)\s*\(|\bx(it|describe|test)\s*\(|\btest\.fixme\s*\(|\bskip\s*:\s*true\b/;
/** Jest's short names for .only. Only in test files: elsewhere, fit() is an ordinary name. */
const FOCUSED_TEST = /\bf(it|describe)\s*\(/;
/** A mobile app's end-to-end test. */
const FLOW_FILE = /(^|\/)\.maestro\/.*\.ya?ml$/;
const FLOW_ASSERTION = /^\s*-?\s*['"]?(assert\w*|extendedWaitUntil)\b/;
/** Only flows tagged smoke run in the preview. */
const FLOW_TAGS = [/^tags\s*:/, /^[^#]*\bsmoke\b/];
const TEST_DECLARATION = /^\s*(it|test)(\.\w+)?\s*\(/;
const ASSERTION = /\bexpect\s*\(|\bassert(\.\w+)?\s*\(/;
const STUB = /not implemented|\bTODO\b.{0,20}\bimplement|\bstub(bed)?\b/i;
/** Numbers that must not go down: coverage and other thresholds. */
const THRESHOLD =
  /\b(lines|branches|functions|statements|threshold)\b["']?\s*[:=]\s*(\d+(?:\.\d+)?)/;
/** Numbers that must not go up: allowed warnings. */
const WARNINGS = /\b(maxWarnings|max-warnings)\b["']?[\s:=]+(\d+)/;

/**
 * @typedef {object} DiffFile
 * @property {string} path
 * @property {string} oldPath
 * @property {boolean} deleted
 * @property {{ line: number, text: string }[]} added
 * @property {string[]} removed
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
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
    if (header) {
      file = {
        oldPath: header[1] ?? '',
        path: header[2] ?? '',
        deleted: false,
        added: [],
        removed: [],
      };
      files.push(file);
      continue;
    }
    if (!file) continue;
    if (raw.startsWith('deleted file mode')) file.deleted = true;
    else if (raw.startsWith('+++') || raw.startsWith('---')) continue;
    else if (raw.startsWith('@@')) lineNo = Number(/\+(\d+)/.exec(raw)?.[1] ?? 1);
    else if (raw.startsWith('+')) file.added.push({ line: lineNo++, text: raw.slice(1) });
    else if (raw.startsWith('-')) file.removed.push(raw.slice(1));
    else if (raw.startsWith(' ')) lineNo++;
  }
  return files;
}

/**
 * Every way a diff weakens the quality bar or touches a protected path.
 * @param {string} diff
 * @returns {Finding[]}
 */
export function checkDiff(diff) {
  /** @type {Finding[]} */
  const findings = [];
  for (const file of parseDiff(diff)) {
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
    const renamedAway =
      (TEST_FILE.test(file.oldPath) && !isTest) || (FLOW_FILE.test(file.oldPath) && !isFlow);

    if ((file.deleted && isTest) || renamedAway) {
      findings.push({
        rule: 'deleted-test',
        file: file.oldPath,
        problem: renamedAway ? 'renames a test so that it no longer runs' : 'deletes a test file',
        fix: 'Keep the tests; make the code pass them.',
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
      if (count(file.removed, TEST_DECLARATION) > count(addedText, TEST_DECLARATION)) {
        findings.push({
          rule: 'deleted-test',
          file: file.path,
          problem: 'removes more tests than it adds',
          fix: 'Keep the tests; make the code pass them.',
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
      if (count(file.removed, assertion) > count(addedText, assertion)) {
        findings.push({
          rule: 'removed-assertion',
          file: file.path,
          problem: 'removes more assertions than it adds',
          fix: 'Keep the assertions; make the code satisfy them.',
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
    /** @type {Map<string, number>} */
    const before = new Map();
    for (const text of file.removed) {
      const m = re.exec(text);
      if (m) before.set(m[1] ?? '', Number(m[2]));
    }
    for (const { line, text } of file.added) {
      const m = re.exec(text);
      const key = m?.[1] ?? '';
      const old = before.get(key);
      if (m && old !== undefined && worse(old, Number(m[2]))) {
        findings.push({
          rule: 'lowered-threshold',
          file: file.path,
          line,
          problem: `changes ${key} from ${old} to ${m[2]}`,
          fix: 'Keep the threshold; meet it.',
        });
      }
    }
  }
  return findings;
}

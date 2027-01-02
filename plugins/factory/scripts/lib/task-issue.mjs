// @ts-check
// The task-issue format (SPEC-define, schemas/task-issue.md): checking a planner's plan,
// ordering it by dependency, rendering each issue's body, and reading a body back (Build and
// Verify use parseTaskIssue). Bodies written through the GitHub form use ### headings; both
// are read.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { PROTECTED, TEST_FILE } from './constraint-check.mjs';
import { FIRST_CYCLE, isTestName } from './cycle.mjs';
import { PLUGIN_ROOT } from './plugin.mjs';
import { validate } from './schema.mjs';

/** Most files an issue should touch before it's split (SPEC-define, "Size"). */
export const MAX_LIKELY_FILES = 5;
const SCREENS_FILE = 'spec/design/screens.json';
const MARKER =
  /<!--\s*factory:task v1(?:\s+key=([a-z0-9][a-z0-9-]*))?(?:\s+cycle=([a-z0-9][a-z0-9-]*))?\s*-->/;

/**
 * @typedef {object} Removal
 * @property {string} file
 * @property {string | null} test  its name as written in the file, or null for the whole file
 * @property {string} why
 */

/**
 * @typedef {object} PlannedIssue
 * @property {string} key
 * @property {string} title
 * @property {string} goal
 * @property {string[]} acceptance
 * @property {string} verify
 * @property {string[]} likelyFiles
 * @property {string} spec
 * @property {string[]} dependsOn
 * @property {'low' | 'medium' | 'high'} risk
 * @property {string} riskReason
 * @property {('web' | 'api' | 'mobile' | 'extension' | 'shared')[]} areas
 * @property {string[]} [screens]  ids in spec/design/screens.json
 * @property {Removal[]} [removesTests]
 */

/**
 * @typedef {object} ParsedIssue
 * @property {string | undefined} key
 * @property {string} goal
 * @property {{ text: string, done: boolean }[]} acceptance
 * @property {string} verify
 * @property {string[]} likelyFiles
 * @property {string} spec
 * @property {number[]} dependsOn
 * @property {string} risk
 * @property {string} riskReason
 */

const ENFORCED = ['--passWithNoTests=false', '--no-passWithNoTests'];
/** pnpm's own options that take a value, and choose where it runs. */
const WHERE = ['--filter', '-F', '-C', '--dir', '--prefix'];

/**
 * Whether one command, scoped to some tests, passes when there are none. The whole suite (`pnpm test`) isn't scoped.
 * @param {string} command @param {boolean} moved whether a `cd` came before it
 */
function passesEmpty(command, moved) {
  const words = command
    .replace(/\s#.*$/, '')
    .replace(/\d*>+(?:&\d|\s*\S+)/g, ' ')
    .split(/[\s()]+/)
    .filter(Boolean);
  while (/^\w+=/.test(words[0] ?? '')) words.shift();
  // Playwright fails by itself when no flow matches, unless it's told not to, or not to run them all.
  if (words.includes('--pass-with-no-tests')) return true;
  if (
    words.some((w) => /^(?:e2e|(?:@playwright\/test|playwright)(?:@.*)?)$/.test(w)) &&
    words.some((w) => /^(?:--list|--help|-h|--only-changed|--shard|--last-failed)(?:=|$)/.test(w))
  )
    return true;
  // What comes after a lone -- is a file name to Vitest and Jest.
  const end = words.indexOf('--');
  const enforced = words.slice(0, end < 0 ? words.length : end).some((w) => ENFORCED.includes(w));
  /** @param {string[]} rest */
  const names = (rest) =>
    rest.some(
      (w, i) => !w.startsWith('-') && !['-c', '--config', '--reporter'].includes(rest[i - 1]),
    );
  const runner = words.findIndex((w) => /^(?:vitest|jest)(?:@|$)/.test(w));
  if (runner >= 0) {
    const rest = words.slice(runner + 1).filter((w) => w !== 'run');
    // Tests picked by name are skipped, not missing, so nothing fails.
    if (rest.some((w) => /^(?:-t|--testNamePattern)(?:=|$)/.test(w))) return true;
    const scoped =
      names(rest) || words.slice(0, runner).some((w) => WHERE.includes(w.split('=')[0]));
    return scoped && !enforced;
  }
  if (!/^(?:pnpm|npm|yarn)$/.test(words[0] ?? '')) return false;
  let at = 1;
  let where = moved;
  for (; words[at]?.startsWith('-') || words[at] === 'run'; at += 1) {
    const option = WHERE.includes(words[at].split('=')[0]);
    where ||= option;
    if (option && !words[at].includes('=')) at += 1;
  }
  // Only the app has a test script of its own, and none passes the flag on in every product.
  return ['test', 't'].includes(words[at]) && (where || names(words.slice(at + 1)));
}

/**
 * Why a Verify command can pass without running a test, or ''.
 * @param {string} verify
 */
export function emptyPass(verify) {
  let moved = false;
  for (const command of verify.split(/&&|\|\||[;|\n]/)) {
    if (/^[\s(]*cd\s/.test(command)) moved ||= !/^[\s(]*cd\s+\.\/?\s*$/.test(command);
    else if (passesEmpty(command, moved))
      return 'passes when no test runs. Use "pnpm exec vitest run --passWithNoTests=false <file from the root>", or for the app "pnpm --filter ./apps/mobile exec jest --passWithNoTests=false <file>". A flow\'s command, "pnpm e2e", needs no option';
  }
  return '';
}

/** One spelling for each path. @param {string} path */
const plainPath = (path) => posix.normalize(path.replaceAll('\\', '/'));

/** Why Build may not change a path, or undefined. @param {string} path a file or a folder */
const protectedWhy = (path) =>
  PROTECTED.find(({ pattern }) => [path, `${path}/`].some((p) => pattern.test(p)))?.why;

/**
 * The paths in the repo's spec/ that a text names.
 * @param {string} text
 */
const specPaths = (text) =>
  text
    .split(/[\s`'"“”‘’(),;:<>[\]{}|&=*]+/)
    .map((word) => plainPath(word.replace(/[.!?]+$/, '')).replace(/^(?:\.\.\/)+/, ''))
    .filter((path) => path.startsWith('spec/'));

/**
 * The screens of the product's design, each with the files of the states that have a page. Throws
 * with the reason when the design can't be read, and returns null when there is none.
 * @param {string} root
 * @returns {Map<string, { state: string, files: string[] }[]> | null}
 */
function readScreens(root) {
  let text;
  try {
    text = readFileSync(join(root, SCREENS_FILE), 'utf8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null;
    throw err;
  }
  const design = JSON.parse(text);
  if (!Array.isArray(design?.screens)) throw new Error('it has no list called "screens"');
  /** @type {Map<string, { state: string, files: string[] }[]>} */
  const screens = new Map();
  for (const [i, screen] of design.screens.entries()) {
    if (typeof screen?.id !== 'string' || !screen.states || typeof screen.states !== 'object')
      throw new Error(`screen ${i + 1} needs an "id" and its "states"`);
    const states = [];
    for (const [state, page] of Object.entries(screen.states)) {
      if (page === null) continue;
      if (typeof page !== 'string' || !/^[^\s/\\]+\.html$/.test(page))
        throw new Error(`${screen.id}'s state "${state}" must be an .html file beside it, or null`);
      const name = `spec/design/${page.slice(0, -'.html'.length)}`;
      const files = [`${name}.html`, `${name}.png`];
      if (design.dark === true) files.push(`${name}.dark.png`);
      states.push({ state, files });
    }
    screens.set(screen.id, states);
  }
  return screens;
}

/**
 * The screens that issues name and the design doesn't have.
 * @param {PlannedIssue[]} issues
 * @param {string} root
 * @returns {string[]} problems
 */
function unknownScreens(issues, root) {
  const naming = issues.filter((issue) => issue.screens?.length);
  if (!naming.length) return [];
  let screens;
  let why = `there is no ${SCREENS_FILE} in this folder. Draw the screen first, or leave "screens" out`;
  try {
    screens = readScreens(root);
  } catch (err) {
    why = `${SCREENS_FILE} can't be read: ${/** @type {Error} */ (err).message}`;
  }
  if (!screens) return naming.map((issue) => `"${issue.key}" names a screen, but ${why}`);
  const known = [...screens.keys()];
  return naming.flatMap((issue) =>
    (issue.screens ?? [])
      .filter((id) => !known.includes(id))
      .map(
        (id) =>
          `"${issue.key}" names the screen "${id}", which isn't in ${SCREENS_FILE}. It has: ${known.join(', ') || 'none'}`,
      ),
  );
}

/**
 * Whether a path is a file's own path from the repo's root, in the same case. The constraint check
 * compares it with the diff's path, and Windows would find it in any case.
 * @param {string} file
 * @param {string} root
 */
function isRepoFile(file, root) {
  let at = root;
  for (const name of file.split('/')) {
    if (!statSync(at).isDirectory() || !readdirSync(at).includes(name)) return false;
    at = join(at, name);
  }
  return statSync(at).isFile();
}

/**
 * Why a file can't be one that an issue removes tests from, or ''.
 * @param {string} file
 * @param {string} root
 */
function badRemoval(file, root) {
  if (!isRepoFile(file, root))
    return "which isn't a file in the repo. Give its path from the repo's root, in the same capitals";
  const why = protectedWhy(file);
  if (why) return `which is ${why}: Build may not change it. Leave its tests as they are`;
  if (!TEST_FILE.test(file))
    return "which isn't a test. List only test files: other files need no approval to change";
  return '';
}

/**
 * What an issue asks for that Build would have to block.
 * @param {PlannedIssue} issue
 * @param {string} root
 * @returns {string[]} problems
 */
function notAllowed(issue, root) {
  /** @type {string[]} */
  const problems = [];
  for (const file of issue.likelyFiles) {
    const why = protectedWhy(plainPath(file));
    if (why)
      problems.push(
        `"${issue.key}" has ${file} as a likely file, which is ${why}: Build may not change it. Plan the issue without it. A change that it does need is made before the plan, or by the owner`,
      );
  }
  for (const criterion of issue.acceptance) {
    const path = specPaths(criterion).find((p) => !/^spec\/design(?:\/|$)/.test(p));
    if (path)
      problems.push(
        `"${issue.key}": its criterion "${criterion}" names ${path}, which is the approved spec: Build may not change it. Say what the product must do instead, and make any change to the spec now, before it's approved`,
      );
  }
  const [path] = specPaths(issue.verify);
  if (path)
    problems.push(
      `"${issue.key}": its verify command names ${path}, which is the approved spec: Build may not change it. Use a command that runs the issue's own tests`,
    );
  for (const file of new Set(issue.removesTests?.map((removal) => removal.file))) {
    const why = badRemoval(file, root);
    if (why) problems.push(`"${issue.key}" removes tests from ${file}, ${why}`);
  }
  const seen = new Set();
  for (const { file, test, why } of issue.removesTests ?? []) {
    const which = test === null ? 'the whole file' : JSON.stringify(test);
    if (test !== null && !isTestName(test))
      problems.push(
        `"${issue.key}" removes a test from ${file} whose name is blank or has characters that can't be seen. Give null, for the whole file`,
      );
    if (!why.trim())
      problems.push(`"${issue.key}" gives no reason to remove ${which} from ${file}`);
    const id = JSON.stringify([file, test]);
    if (seen.has(id)) problems.push(`"${issue.key}" removes ${which} from ${file} twice`);
    seen.add(id);
  }
  return problems;
}

/**
 * Checks a plan: the schema, then unique keys, known dependencies, no cycles, issue size, and that
 * no issue asks for what Build may not do.
 * Returns the issues in dependency order (plan order where dependencies allow), or problems.
 * @param {unknown} plan
 * @param {string} [root]  the product's folder, where its design and its tests are
 * @returns {{ ok: true, ordered: PlannedIssue[] } | { ok: false, problems: string[] }}
 */
export function checkPlan(plan, root = process.cwd()) {
  const schema = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'schemas', 'plan.schema.json'), 'utf8'));
  const invalid = validate(schema, plan);
  if (invalid.length) return { ok: false, problems: invalid };
  const issues = /** @type {{ issues: PlannedIssue[] }} */ (plan).issues;

  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, PlannedIssue>} */
  const byKey = new Map();
  for (const issue of issues) {
    if (byKey.has(issue.key)) problems.push(`two issues have the key "${issue.key}"`);
    byKey.set(issue.key, issue);
  }
  for (const issue of issues) {
    for (const dep of issue.dependsOn) {
      if (dep === issue.key) problems.push(`"${issue.key}" depends on itself`);
      else if (!byKey.has(dep))
        problems.push(`"${issue.key}" depends on "${dep}", which isn't in the plan`);
    }
    const weak = emptyPass(issue.verify);
    if (weak) problems.push(`"${issue.key}": its verify command ${weak}`);
    if (issue.likelyFiles.length > MAX_LIKELY_FILES) {
      problems.push(
        `"${issue.key}" touches ${issue.likelyFiles.length} files (more than ${MAX_LIKELY_FILES}): split it into smaller issues`,
      );
    }
    problems.push(...notAllowed(issue, root));
  }
  problems.push(...unknownScreens(issues, root));
  if (problems.length) return { ok: false, problems };

  const cycle = findCycle(issues, byKey);
  if (cycle) return { ok: false, problems: [`dependencies form a cycle: ${cycle.join(' → ')}`] };
  return { ok: true, ordered: topoOrder(issues, byKey) };
}

/**
 * @param {PlannedIssue[]} issues
 * @param {Map<string, PlannedIssue>} byKey
 * @returns {string[] | null} the keys around one cycle, first key repeated at the end
 */
function findCycle(issues, byKey) {
  /** @type {Map<string, 'visiting' | 'done'>} */
  const state = new Map();
  /** @type {string[]} */
  const stack = [];
  /**
   * @param {string} key
   * @returns {string[] | null}
   */
  const visit = (key) => {
    state.set(key, 'visiting');
    stack.push(key);
    for (const dep of byKey.get(key)?.dependsOn ?? []) {
      if (state.get(dep) === 'visiting') return [...stack.slice(stack.indexOf(dep)), dep];
      if (!state.has(dep)) {
        const found = visit(dep);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(key, 'done');
    return null;
  };
  for (const issue of issues) {
    if (!state.has(issue.key)) {
      const found = visit(issue.key);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Kahn's algorithm, always taking the earliest issue in plan order that's ready.
 * @param {PlannedIssue[]} issues
 * @param {Map<string, PlannedIssue>} byKey
 */
function topoOrder(issues, byKey) {
  /** @type {PlannedIssue[]} */
  const ordered = [];
  const placed = new Set();
  while (ordered.length < issues.length) {
    const next = issues.find(
      (i) => !placed.has(i.key) && i.dependsOn.every((d) => placed.has(d) || !byKey.has(d)),
    );
    if (!next) throw new Error('topoOrder: no issue is ready (a cycle slipped through)');
    ordered.push(next);
    placed.add(next.key);
  }
  return ordered;
}

/**
 * The sections that only some issues have. They come last, where parseTaskIssue leaves them out.
 * @param {PlannedIssue} issue
 * @param {string} root
 */
function extraSections({ screens = [], removesTests = [] }, root) {
  const lines = [];
  if (screens.length) {
    const design = readScreens(root);
    lines.push('## Screens');
    for (const id of screens) {
      const states = design?.get(id);
      if (!states) throw new Error(`renderTaskIssue: no screen "${id}" in ${SCREENS_FILE}`);
      lines.push(`- ${id}`, ...states.map((s) => `  - ${s.state}: ${s.files.join(', ')}`));
    }
    lines.push('');
  }
  if (removesTests.length) {
    lines.push('## Tests it removes');
    for (const { file, test, why } of removesTests)
      lines.push(`- ${file}, ${test === null ? 'the whole file' : `the test "${test}"`}: ${why}`);
    lines.push('');
  }
  return lines;
}

/**
 * The issue body, in the format Build and Verify read.
 * @param {PlannedIssue} issue
 * @param {Map<string, number>} numbers  issue numbers of the keys it depends on
 * @param {string} [cycle]  the slug of the cycle that plans it
 * @param {string} [root]  the product's folder, where its design is
 */
export function renderTaskIssue(issue, numbers, cycle, root = process.cwd()) {
  const deps = issue.dependsOn.map((k) => {
    const n = numbers.get(k);
    if (n === undefined) throw new Error(`renderTaskIssue: no issue number yet for "${k}"`);
    return `#${n}`;
  });
  const verify = issue.verify.includes('`')
    ? `\`\`\`sh\n${issue.verify}\n\`\`\``
    : `\`${issue.verify}\``;
  return [
    `<!-- factory:task v1 key=${issue.key}${cycle ? ` cycle=${cycle}` : ''} -->`,
    '## Goal',
    issue.goal,
    '',
    '## Acceptance criteria',
    ...issue.acceptance.map((a) => `- [ ] ${a}`),
    '',
    '## Verify',
    verify,
    '',
    '## Likely files',
    ...issue.likelyFiles.map((f) => `- ${f}`),
    '',
    '## Spec',
    issue.spec,
    '',
    '## Depends on',
    deps.length ? deps.join(', ') : 'none',
    '',
    '## Risk',
    `${issue.risk}: ${issue.riskReason}`,
    '',
    ...extraSections(issue, root),
  ].join('\n');
}

const SECTIONS = [
  'Goal',
  'Acceptance criteria',
  'Verify',
  'Likely files',
  'Spec',
  'Depends on',
  'Risk',
];

/**
 * Reads a task issue's body: one the factory wrote (## headings) or one filled in through
 * the issue form (### headings). Missing sections come back empty.
 * @param {string} body
 * @returns {ParsedIssue}
 */
export function parseTaskIssue(body) {
  const text = body.replace(/\r\n/g, '\n');
  /** @type {Record<string, string>} */
  const sections = {};
  const heading = new RegExp(`^#{2,3}\\s+(${SECTIONS.join('|')})\\s*$`, 'gm');
  const marks = [...text.matchAll(heading)];
  marks.forEach((m, i) => {
    const start = (m.index ?? 0) + m[0].length;
    const end = marks[i + 1]?.index ?? text.length;
    sections[m[1] ?? ''] = text.slice(start, end).trim();
  });
  const lines = (/** @type {string} */ name) =>
    (sections[name] ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  const unquote = (/** @type {string} */ s) =>
    s
      .replace(/^```\w*\n?|\n?```$/g, '')
      .replace(/^`([^`]*)`$/, '$1')
      .trim();
  const [riskText = ''] = (sections.Risk ?? '').split(/\n## (?:Screens|Tests it removes)\n/);
  const [risk = '', ...why] = riskText.split(':');
  return {
    key: MARKER.exec(text)?.[1],
    goal: sections.Goal ?? '',
    acceptance: lines('Acceptance criteria')
      .map((l) => /^[-*]\s+\[([ xX])\]\s+(.*)$/.exec(l))
      .filter((m) => m !== null)
      .map((m) => ({ text: m[2] ?? '', done: m[1] !== ' ' })),
    verify: unquote(sections.Verify ?? ''),
    likelyFiles: lines('Likely files')
      .map((l) => l.replace(/^[-*]\s+/, '').replace(/^`|`$/g, ''))
      .filter((l) => l && !/^_?no response_?$/i.test(l)),
    spec: (sections.Spec ?? '').replace(/^_?no response_?$/i, ''),
    dependsOn: [...(sections['Depends on'] ?? '').matchAll(/#(\d+)/g)].map((m) => Number(m[1])),
    risk: risk.trim().toLowerCase(),
    riskReason: why.join(':').trim(),
  };
}

/**
 * The key in a body's factory:task marker, if it has one.
 * @param {string} body
 */
export const taskKey = (body) => MARKER.exec(body)?.[1];

/**
 * The cycle that planned an issue. One without a cycle in its marker is from the first: issues
 * had none before 0.11.0.
 * @param {string} body
 */
export const taskCycle = (body) => MARKER.exec(body)?.[2] ?? FIRST_CYCLE;

/** The labels a planned issue gets. @param {PlannedIssue} issue */
export const taskLabels = (issue) => [
  'factory:task',
  'factory:planned',
  `risk:${issue.risk}`,
  ...issue.areas.map((a) => `area:${a}`),
];

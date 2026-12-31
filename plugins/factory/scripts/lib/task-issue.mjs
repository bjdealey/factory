// @ts-check
// The task-issue format (SPEC-define, schemas/task-issue.md): checking a planner's plan,
// ordering it by dependency, rendering each issue's body, and reading a body back (Build and
// Verify use parseTaskIssue). Bodies written through the GitHub form use ### headings; both
// are read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIRST_CYCLE } from './cycle.mjs';
import { PLUGIN_ROOT } from './plugin.mjs';
import { validate } from './schema.mjs';

/** Most files an issue should touch before it's split (SPEC-define, "Size"). */
export const MAX_LIKELY_FILES = 5;
const MARKER =
  /<!--\s*factory:task v1(?:\s+key=([a-z0-9][a-z0-9-]*))?(?:\s+cycle=([a-z0-9][a-z0-9-]*))?\s*-->/;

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

/**
 * Checks a plan: the schema, then unique keys, known dependencies, no cycles, and issue size.
 * Returns the issues in dependency order (plan order where dependencies allow), or problems.
 * @param {unknown} plan
 * @returns {{ ok: true, ordered: PlannedIssue[] } | { ok: false, problems: string[] }}
 */
export function checkPlan(plan) {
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
  }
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
 * The issue body, in the format Build and Verify read.
 * @param {PlannedIssue} issue
 * @param {Map<string, number>} numbers  issue numbers of the keys it depends on
 * @param {string} [cycle]  the slug of the cycle that plans it
 */
export function renderTaskIssue(issue, numbers, cycle) {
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
  const [risk = '', ...why] = (sections.Risk ?? '').split(':');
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

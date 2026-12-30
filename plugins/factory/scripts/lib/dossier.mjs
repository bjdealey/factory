// @ts-check
// The release dossier (SPEC-verify): the release PR's body, which is everything you need to
// decide Gate 2. An interface: Operate and the format check read it. Pure.
import { PROTECTED } from './constraint-check.mjs';

export const SECTIONS = [
  'What ships',
  'Evidence',
  "Risks and how they're handled",
  'Migrations',
  'Factory files changed',
  'If it goes wrong',
  'Budget',
  'Not in this release',
];
const GATE_LINE =
  /^\*\*Merging this PR is Gate 2\.\*\* It deploys v(\d+\.\d+\.\d+\S*) to production\./;

/** What must never appear in a public PR body. */
const SECRETS = [
  { name: 'a GitHub token', pattern: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,})/ },
  { name: 'an Anthropic key', pattern: /\bsk-ant-[\w-]{10,}/ },
  { name: 'a Sentry token', pattern: /\bsntry[su]_[\w=]{20,}/ },
  { name: 'a private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'a Sentry DSN', pattern: /https:\/\/[0-9a-f]{16,}@[\w.-]*sentry\.io/ },
  {
    name: 'an email address',
    pattern: /\b[\w.+-]+@(?!users\.noreply\.github\.com\b)[\w-]+\.[\w.-]*[a-z]{2,}\b/i,
  },
];

/**
 * @typedef {object} DossierInput
 * @property {string} repo owner/name
 * @property {string} version the version this release deploys
 * @property {string} previousTag '' for a first release
 * @property {{ number: number, title: string, risk: string, approved?: boolean }[]} ships approved: in this
 *   feature's spec PR; the rest are fixes and other issues that go out with it
 * @property {string} ciUrl
 * @property {{ label: string, detail: string, url: string }[]} evidence
 * @property {string} stagingUrl
 * @property {string} sha
 * @property {string[]} warnings
 * @property {string[]} gate1Risks doubt-review risks Gate 1 accepted
 * @property {string[]} notes the release lead's launch notes
 * @property {{ files: string[], reviewed: boolean }} migrations
 * @property {string[]} changedFiles every file the release PR changes
 * @property {{ calls: number, share: number, cap: number }} budget
 * @property {{ number: number, title: string }[]} deferred open factory:planned issues
 */

/** @param {string} text */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);

/** @param {string} text @param {string} url */
const link = (text, url) => (url ? `[${text}](${url})` : text);

/**
 * A list folded away until it's opened: the PR is often read on a phone.
 * @param {string} summary
 * @param {string[]} items
 */
const folded = (summary, items) => [
  '<details>',
  `<summary>${summary}</summary>`,
  '',
  // A finding that names these tags must not end the fold.
  ...items.map((item) => `- ${item.replace(/<(?=\/?(?:details|summary)\b)/gi, '&lt;')}`),
  '',
  '</details>',
  '',
];

/** @param {number} n @param {string} one */
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** @param {number} share */
const percent = (share) => `${Math.round(share * 1000) / 10}%`;

/**
 * Factory files the release changes: the paths the constraint check protects.
 * @param {string[]} files
 */
export const factoryFiles = (files) =>
  files.filter((file) => PROTECTED.some((p) => p.pattern.test(file)));

/**
 * Agent calls this build-out spent, from the ledger's runs: every run since the previous release.
 * @param {{ startedAt: string, agentCalls: number }[]} runs
 * @param {string | null} since when the previous release was published; null for a first one
 * @param {{ weeklyAgentCalls: number, cap: number }} estimates
 */
export function budgetFromRuns(runs, since, estimates) {
  const calls = runs
    .filter((run) => !since || run.startedAt >= since)
    .reduce((sum, run) => sum + run.agentCalls, 0);
  return { calls, share: calls / estimates.weeklyAgentCalls, cap: estimates.cap };
}

/**
 * The bullet points of a markdown section, e.g. the Gate 1 PR's "Known risks".
 * @param {string} body
 * @param {string} heading
 */
export function sectionItems(body, heading) {
  const text = body.replace(/\r\n/g, '\n');
  const start = text.search(new RegExp(`^## ${escapeRegExp(heading)}\\s*$`, 'm'));
  if (start < 0) return [];
  const rest = text.slice(start).split('\n').slice(1);
  const end = rest.findIndex((line) => /^## /.test(line));
  return (end < 0 ? rest : rest.slice(0, end))
    .map((line) => line.trim())
    .filter((line) => /^[-*] /.test(line))
    .map((line) => line.slice(2).trim())
    .filter((line) => !/^none\.?$/i.test(line));
}

/**
 * The release PR body.
 * @param {DossierInput} d
 */
export function renderDossier(d) {
  const compare = `https://github.com/${d.repo}/compare/main...develop`;
  const evidence = d.evidence.map((e) => `${e.label}: ${link(e.detail, e.url)}`);
  const high = d.ships.filter((s) => s.risk === 'high');
  const factory = factoryFiles(d.changedFiles);
  const rollback = d.previousTag
    ? [
        `- Automatic: if the production smoke check fails, \`release.yml\` redeploys ${d.previousTag} within 15 minutes and opens an issue.`,
        `- Manual: \`gh workflow run release.yml -f ref=${d.previousTag}\` (you run this).`,
      ]
    : [
        "- This is the first release, so there's no earlier version to roll back to. If the production smoke check fails, the release run fails, no tag is made and an issue is opened.",
        '- Manual: fix forward through a hotfix PR into `main`.',
      ];
  // What the owner should read first; each is spelled out in its own section.
  const look = [
    ...(high.length ? [`high-risk ${high.map((s) => `#${s.number}`).join(', ')}`] : []),
    ...(d.gate1Risks.length ? [count(d.gate1Risks.length, 'known risk')] : []),
    ...(d.notes.length ? [count(d.notes.length, 'launch note')] : []),
    ...(d.migrations.files.length ? [count(d.migrations.files.length, 'migration')] : []),
    ...(factory.length ? [`⚠ ${count(factory.length, 'factory file')} changed`] : []),
  ];
  const lines = [
    `**Merging this PR is Gate 2.** It deploys v${d.version} to production. Nothing else is needed from you.`,
    '',
    `- **Ships:** ${d.ships.length ? count(d.ships.length, 'change') : 'maintenance only'}, listed below.`,
    '- **Checks:** none found anything that blocks the release.',
    `- **Read before merging:** ${look.length ? look.join(', ') : 'nothing in particular'}.`,
    '',
    '## What ships',
    ...(d.ships.length
      ? d.ships.map(
          (s) =>
            `- #${s.number} ${s.title} (risk: ${s.risk}${s.approved ? '; in the spec PR' : ''})`,
        )
      : ['- No factory issues: maintenance changes only.']),
    '## Evidence',
    `- CI: ${link(d.ciUrl ? 'develop is green' : 'see the checks on this PR', d.ciUrl)}`,
    `- Staging: the repo's \`STAGING_URL\` (sha ${d.sha.slice(0, 7)})`,
    '',
    ...(evidence.length ? folded(`What the checks saw (${evidence.length})`, evidence) : []),
    "## Risks and how they're handled",
    `- High-risk changes: ${high.length ? `${high.map((s) => `#${s.number}`).join(', ')} (each had the full review panel: lead, security, performance and accessibility)` : 'none'}`,
    `- Doubt-review risks from Gate 1 still open: ${d.gate1Risks.length ? '' : 'none'}`.trimEnd(),
    ...d.gate1Risks.map((r) => `  - ${r}`),
    ...d.notes.map((n) => `- Launch note: ${n}`),
    '',
    ...(d.warnings.length
      ? folded(
          `${count(d.warnings.length, 'warning')} that ${d.warnings.length === 1 ? "doesn't" : "don't"} block`,
          d.warnings,
        )
      : []),
    '## Migrations',
    d.migrations.files.length
      ? `- ${d.migrations.files.map((f) => `\`${f}\``).join(', ')}: expand/contract${d.migrations.reviewed ? ', reviewed by the release lead (rollback-safe ✓)' : ''}`
      : '- None',
    '## Factory files changed',
    factory.length
      ? `- ⚠ This release changes ${factory.map((f) => `\`${f}\``).join(', ')}: ${link('the diff', compare)}. Check these before merging.`
      : '- None',
    '## If it goes wrong',
    ...rollback,
    '## Budget',
    `- This build-out: ~${d.budget.calls} agent calls ≈ ${percent(d.budget.share)} of the weekly allowance (cap ${percent(d.budget.cap)})${d.budget.share > d.budget.cap ? ' ⚠ over the cap' : ''}`,
    '## Not in this release',
    d.deferred.length
      ? `- Deferred / newly found \`factory:planned\` issues: ${d.deferred.map((i) => `#${i.number}`).join(', ')}`
      : '- Nothing deferred.',
    '',
  ];
  return lines.join('\n');
}

/**
 * Problems with a dossier: the Gate 2 line, every section once and in order, no secrets.
 * @param {string} text
 * @returns {string[]}
 */
export function checkDossier(text) {
  const body = text.replace(/\r\n/g, '\n');
  /** @type {string[]} */
  const problems = [];
  if (!GATE_LINE.test(body.split('\n')[0] ?? '')) {
    problems.push(
      'the first line must be "**Merging this PR is Gate 2.** It deploys v<x.y.z> to production."',
    );
  }
  let last = -1;
  for (const section of SECTIONS) {
    const matches = [...body.matchAll(new RegExp(`^## ${escapeRegExp(section)}\\s*$`, 'gm'))];
    if (matches.length !== 1) {
      problems.push(`"## ${section}" must appear exactly once (found ${matches.length})`);
      continue;
    }
    const at = matches[0].index ?? 0;
    if (at < last) problems.push(`"## ${section}" is out of order`);
    last = at;
  }
  for (const { name, pattern } of SECRETS) {
    if (pattern.test(body)) problems.push(`it contains ${name}; the PR is public`);
  }
  return problems;
}

/** The version a dossier deploys, or null. @param {string} text */
export const dossierVersion = (text) => GATE_LINE.exec(text.replace(/\r\n/g, '\n'))?.[1] ?? null;

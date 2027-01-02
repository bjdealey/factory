// @ts-check
// The release dossier (SPEC-verify): the release PR's body, which is everything you need to
// decide Gate 2. An interface: Operate and the format check read it. Pure.
import { PROTECTED } from './constraint-check.mjs';
import { isOwners } from './product.mjs';
import { harmlessText } from './public-text.mjs';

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
  /^\*\*Merging this PR is Gate 2\.\*\* It (?:deploys v(\d+\.\d+\.\d+\S*) to production|sends v(\d+\.\d+\.\d+\S*) to testers on (?:TestFlight|Google Play|TestFlight and Google Play)|publishes v(\d+\.\d+\.\d+\S*) as a zip on GitHub)\./;

/** Files that an adopted repo shares with the factory: adopting merges or keeps its own. */
const SHARED = [
  ...['package.json', '.gitignore', '.gitattributes', '.prettierignore'],
  ...['README.md', 'LICENSE'],
];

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
 * @property {{ states: number, compared: number }} [drawn] the states of the drawn screens, and how many were compared
 * @property {TriedControls} [controls] what became of the controls on the drawn screens
 * @property {string[]} gate1Risks doubt-review risks Gate 1 accepted
 * @property {string[]} notes the release lead's launch notes
 * @property {{ files: string[], reviewed: boolean }} migrations
 * @property {string[]} changedFiles every file the release PR changes
 * @property {{ calls: number, share: number, cap: number }} budget
 * @property {{ number: number, title: string }[]} deferred open factory:planned issues
 * @property {MobileRelease} [mobile] for an app, which has no staging and no production
 * @property {ExtensionRelease} [extension] for a browser extension, which has neither, and no way back but by hand
 */
/**
 * @typedef {object} TriedControls
 * @property {number} total without those that were dropped
 * @property {number} worked
 * @property {{ control: string, does: string, reason: string, note: string }[]} notTried
 * @property {{ control: string, does: string, issue: number, comment: string }[]} dropped comment: the owner's, its address
 */
/**
 * @typedef {object} ExtensionRelease
 * @property {string} name the product's, which the zip and its folder have too
 * @property {{ sites: string[], permissions: string[] }} added what it can reach that the previous version couldn't
 */
/**
 * @typedef {object} MobileRelease
 * @property {string[]} stores ios, android or both
 * @property {string} previewUrl the run that ran the app
 * @property {string} expoProject empty until setup
 * @property {string} ascApp empty until setup
 * @property {string[]} [existing] in an adopted repo, its own files: paths, and folders ending in "/"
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

/** @type {Record<string, string>} */
const NOT_TRIED = {
  payment: 'it needs a payment',
  account: 'it needs a real account',
  device: 'it needs a device',
  'third-party': 'it needs another company',
};

/** What became of the controls on the drawn screens. @param {TriedControls} controls */
function controlLines({ total, worked, notTried, dropped }) {
  const name = (/** @type {{ control: string, does: string }} */ { control, does }) =>
    `  - \`${control}\` (${harmlessText(does)})`;
  return [
    ...(total ? [`- Controls on the drawn screens: ${worked} of ${total} worked when tried.`] : []),
    ...(notTried.length
      ? [
          '- **Not tried:**',
          ...notTried.map((one) => {
            const note = harmlessText(one.note);
            return `${name(one)}: ${NOT_TRIED[one.reason] ?? harmlessText(one.reason)}${note ? `. ${note}` : ''}`;
          }),
        ]
      : []),
    ...(dropped.length
      ? [
          '- **Dropped since the design:**',
          ...dropped.map(
            (one) =>
              `${name(one)}: ${link("the owner's comment", one.comment)}, done in #${one.issue}`,
          ),
        ]
      : []),
  ];
}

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
 * The files of an adopted repo that an app's release changes: the owner's own, and those it shares with the factory.
 * @param {string[]} files
 * @param {string[]} existing
 */
export const existingFiles = (files, existing) =>
  files.filter((file) => SHARED.includes(file) || isOwners(file, existing, true));

/**
 * What each store still needs from the owner, as far as it can be told from here.
 * @param {MobileRelease} mobile
 * @param {boolean} first whether nothing was released before
 */
function storeNeeds({ stores, expoProject, ascApp }, first) {
  const ios = stores.includes('ios');
  const missing = [
    ...(expoProject ? [] : ["Expo's project id (`mobile.expoProject`)"]),
    ...(ios && !ascApp ? ["App Store Connect's app id (`mobile.ascApp`)"] : []),
  ];
  return [
    ...(missing.length
      ? [
          `  - ⚠ Before merging: ${missing.join(' and ')} in \`.factory/product.json\`, on \`develop\`. Without ${missing.length > 1 ? 'them' : 'it'} the release stops before any build.`,
        ]
      : []),
    ...(first
      ? [
          "  - ⚠ Before merging: the signing key and store key steps of the setup checklist. Nothing here can check them, and without them the release fails once it's building.",
        ]
      : []),
    ...(ios
      ? [
          "  - TestFlight: Apple can still hold or refuse the build, and testers outside your team get it only after Apple's beta review. Check that they see it.",
        ]
      : []),
    ...(stores.includes('android')
      ? [
          first
            ? "  - Google Play: Google takes an app's first release only by hand. If this app hasn't had one, this release fails there, and its issue links the file to upload and says where."
            : '  - Google Play: nothing. Check that testers see it.',
        ]
      : []),
  ];
}

/** An app's own words in the dossier. @param {DossierInput} d @param {MobileRelease} mobile */
function mobileText(d, mobile) {
  const ios = mobile.stores.includes('ios');
  const android = mobile.stores.includes('android');
  const names = [...(ios ? ['TestFlight'] : []), ...(android ? ['Google Play'] : [])];
  const changed = mobile.existing ? existingFiles(d.changedFiles, mobile.existing) : null;
  const published = 'Merging also publishes them to whatever site `main` serves.';
  return {
    gate: `It sends v${d.version} to testers on ${names.join(' and ')}. Nothing goes to the public.`,
    needs: ['- **Needed from you in the stores:**', ...storeNeeds(mobile, !d.previousTag)],
    evidence: `- Preview: ${link('the run that ran the app', mobile.previewUrl)} (sha ${d.sha.slice(0, 7)})`,
    ships: !changed
      ? []
      : changed.length
        ? [
            `- ⚠ It changes ${count(changed.length, 'file')} of your own, or that you share with the factory. ${published}`,
            '',
            ...folded(
              'Those files',
              changed.map((f) => `\`${f}\``),
            ),
          ]
        : ['- It changes none of your own files.'],
    wrong: [
      `- If a build or an upload fails, nothing is published, and an issue says what each store has. ${d.previousTag ? `Testers keep ${d.previousTag}.` : 'Testers have no earlier version.'}`,
      "- A store can't take a build back. To stop a bad one (you do this):",
      ...(ios
        ? [
            '  - TestFlight: in App Store Connect, open TestFlight, then the build, and choose Expire Build.',
          ]
        : []),
      ...(android
        ? [
            '  - Google Play: in the Play Console, open Testing, Internal testing, and choose Pause track.',
          ]
        : []),
      '- Then fix it in a newer version, through a hotfix PR into `main`.',
    ],
  };
}

const UNTRIED = "The live site wasn't tested: the flows run on sample pages.";
/**
 * What no check of an extension can tell, and how the owner can. `ciUrl` is the run that kept the build.
 * @param {string} ciUrl
 */
export const untried = (ciUrl) =>
  `${UNTRIED} Before merging, try this build on it: download the artifact "extension" at the bottom of ${ciUrl || "develop's newest ci run"} (GitHub keeps it for 14 days), unzip it and load the folder, in a browser profile made for this. It has the same ID as the installed version and would share its settings. Try it in Edge too.`;

/** An extension's own words in the dossier. @param {DossierInput} d @param {ExtensionRelease} extension */
function extensionText(d, { name, added }) {
  const list = (/** @type {string[]} */ all) => all.map((one) => `\`${one}\``).join(', ');
  const releases = `https://github.com/${d.repo}/releases`;
  const any = added.sites.length + added.permissions.length;
  const since = d.previousTag
    ? `that ${d.previousTag} didn't have`
    : 'all new, as nothing was released before';
  return {
    gate: `It publishes v${d.version} as a zip on GitHub. Browsers don't update by themselves.`,
    needs: [
      `- ⚠ **Needed from you:** ${untried(d.ciUrl)}`,
      '- **After merging,** everyone who uses it, you too, installs the new version by hand. Its notes on the Releases page say how.',
    ],
    look: any ? ['⚠ new access'] : [],
    evidence: `- Preview: built from \`develop\` and run in Chromium (sha ${d.sha.slice(0, 7)})`,
    risks: any
      ? [
          `- ⚠ New access, ${since}:`,
          ...(added.sites.length ? [`  - Sites: ${list(added.sites)}`] : []),
          ...(added.permissions.length ? [`  - Permissions: ${list(added.permissions)}`] : []),
        ]
      : [`- New access: none. It has no site and no permission ${since}.`],
    ships: [],
    wrong: [
      "- If the release fails, nothing is published, nobody's version changes, and an issue says which step failed.",
      d.previousTag
        ? `- If this version is bad, install the one before by hand: download \`${name}-${d.previousTag}.zip\` from [${d.previousTag}](${releases}/tag/${d.previousTag}), put its folder in the place of the new one, and choose Reload on the extension. What was saved in it stays.`
        : '- There is no earlier version to install. If this one is bad, remove it in the browser, which also deletes what was saved in it.',
      `- To stop others installing it, delete it on the [Releases page](${releases}), or say so in its notes. Their browsers tell them nothing.`,
      '- Then fix it in a newer version, through a hotfix PR into `main`.',
    ],
  };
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
  const extension = d.extension && extensionText(d, d.extension);
  const app = extension ?? (d.mobile && mobileText(d, d.mobile));
  // An extension's stands at the top.
  const warnings = extension ? d.warnings.filter((w) => !w.startsWith(UNTRIED)) : d.warnings;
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
  const { states = 0, compared = 0 } = d.drawn ?? {};
  const look = [
    ...(extension?.look ?? []),
    ...(states > compared
      ? [
          compared
            ? `${states - compared} of ${states} drawn states not compared with their pictures`
            : 'no drawn screen was compared with its picture',
        ]
      : []),
    ...(d.controls?.notTried.length
      ? [`${count(d.controls.notTried.length, 'drawn control')} not tried`]
      : []),
    ...(d.controls?.dropped.length
      ? [`${count(d.controls.dropped.length, 'control')} dropped since the design`]
      : []),
    ...(high.length ? [`high-risk ${high.map((s) => `#${s.number}`).join(', ')}`] : []),
    ...(d.gate1Risks.length ? [count(d.gate1Risks.length, 'known risk')] : []),
    ...(d.notes.length ? [count(d.notes.length, 'launch note')] : []),
    ...(d.migrations.files.length ? [count(d.migrations.files.length, 'migration')] : []),
    ...(factory.length ? [`⚠ ${count(factory.length, 'factory file')} changed`] : []),
  ];
  const lines = [
    `**Merging this PR is Gate 2.** ${app?.gate ?? `It deploys v${d.version} to production. Nothing else is needed from you.`}`,
    '',
    `- **Ships:** ${d.ships.length ? count(d.ships.length, 'change') : 'maintenance only'}, listed below.`,
    '- **Checks:** none found anything that blocks the release.',
    `- **Read before merging:** ${look.length ? look.join(', ') : 'nothing in particular'}.`,
    ...(app?.needs ?? []),
    '',
    '## What ships',
    ...(d.ships.length
      ? d.ships.map(
          (s) =>
            `- #${s.number} ${s.title} (risk: ${s.risk}${s.approved ? '; in the spec PR' : ''})`,
        )
      : ['- No factory issues: maintenance changes only.']),
    ...(app?.ships ?? []),
    '## Evidence',
    `- CI: ${link(d.ciUrl ? 'develop is green' : 'see the checks on this PR', d.ciUrl)}`,
    app?.evidence ?? `- Staging: the repo's \`STAGING_URL\` (sha ${d.sha.slice(0, 7)})`,
    ...(d.controls ? controlLines(d.controls) : []),
    '',
    ...(evidence.length ? folded(`What the checks saw (${evidence.length})`, evidence) : []),
    "## Risks and how they're handled",
    `- High-risk changes: ${high.length ? `${high.map((s) => `#${s.number}`).join(', ')} (each had the full review panel: lead, security, performance and accessibility)` : 'none'}`,
    `- Doubt-review risks from Gate 1 still open: ${d.gate1Risks.length ? '' : 'none'}`.trimEnd(),
    ...d.gate1Risks.map((r) => `  - ${r}`),
    ...d.notes.map((n) => `- Launch note: ${n}`),
    ...(extension?.risks ?? []),
    '',
    ...(warnings.length
      ? folded(
          `${count(warnings.length, 'warning')} that ${warnings.length === 1 ? "doesn't" : "don't"} block`,
          warnings,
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
    ...(app?.wrong ?? rollback),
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
      'the first line must be "**Merging this PR is Gate 2.** It deploys v<x.y.z> to production." or, for an app, "… It sends v<x.y.z> to testers on <stores>.", or, for an extension, "… It publishes v<x.y.z> as a zip on GitHub."',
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
  // Without what harmlessText puts in, which would hide an address from this.
  const bare = body.replaceAll('\u200b', '');
  for (const { name, pattern } of SECRETS) {
    if (pattern.test(bare)) problems.push(`it contains ${name}; the PR is public`);
  }
  return problems;
}

/** The version a dossier releases, or null. @param {string} text */
export const dossierVersion = (text) => {
  const line = GATE_LINE.exec(text.replace(/\r\n/g, '\n'));
  return line?.[1] ?? line?.[2] ?? line?.[3] ?? null;
};

// @ts-check
// T44: the release dossier renders every section from a findings fixture and the ledger, flags
// factory files, matches its budget line to runs[], and opens the release PR only after a pass.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESTIMATES } from '../../plugins/factory/scripts/budget.mjs';
import {
  budgetFromRuns,
  checkDossier,
  dossierVersion,
  factoryFiles,
  renderDossier,
  SECTIONS,
  sectionItems,
  untried,
} from '../../plugins/factory/scripts/lib/dossier.mjs';
import { extensionSettings, newExtensionKey } from '../../plugins/factory/scripts/lib/product.mjs';
import { STAGING } from './harness.mjs';

const BIN = fileURLToPath(new URL('../../plugins/factory/scripts/', import.meta.url));
const STUB = fileURLToPath(new URL('../build/gh-stub.mjs', import.meta.url));

/** @type {import('../../plugins/factory/scripts/lib/dossier.mjs').DossierInput} */
const INPUT = {
  repo: 'o/r',
  version: '0.2.0',
  previousTag: 'v0.1.0',
  ships: [
    { number: 7, title: 'Parse custom components', risk: 'medium' },
    { number: 9, title: 'Sign-in with a magic link', risk: 'high' },
  ],
  ciUrl: 'https://github.com/o/r/actions/runs/1',
  evidence: [
    { label: 'E2E', detail: '42/42 against staging', url: '' },
    { label: 'Sentry release', detail: 'source maps ✓', url: 'https://sentry.example.test/r/1' },
  ],
  stagingUrl: STAGING,
  sha: 'abc1234def5678',
  warnings: ['docs: the README screenshot is out of date'],
  gate1Risks: ['No rate limit on exports: acceptable for a solo-user V1'],
  notes: ['Tell early users that exports are capped at 50 screens'],
  migrations: { files: ['apps/api/migrations/0002_add_owner.sql'], reviewed: true },
  changedFiles: ['apps/web/src/App.tsx', '.claude/settings.json'],
  budget: { calls: 126, share: 0.2, cap: 0.3 },
  deferred: [{ number: 31, title: 'Dark mode' }],
};

describe('renderDossier', () => {
  it('renders every section in order, starting with the Gate 2 line', () => {
    const text = renderDossier(INPUT);
    assert.deepEqual(checkDossier(text), []);
    assert.equal(dossierVersion(text), '0.2.0');
    assert.match(text.split('\n')[0], /^\*\*Merging this PR is Gate 2\.\*\* It deploys v0\.2\.0/);
    const at = SECTIONS.map((s) => text.indexOf(`\n## ${s}\n`));
    assert.ok(at.every((i) => i > 0));
    assert.deepEqual(
      [...at].sort((a, b) => a - b),
      at,
    );
  });

  it('lists what ships, the evidence, risks, migrations, rollback and what is deferred', () => {
    const text = renderDossier(INPUT);
    assert.match(text, /- #7 Parse custom components \(risk: medium\)/);
    assert.match(text, /CI: \[develop is green\]\(https:\/\/github\.com\/o\/r\/actions\/runs\/1\)/);
    assert.match(text, /E2E: 42\/42 against staging/);
    assert.match(
      text,
      /Sentry release: \[source maps ✓\]\(https:\/\/sentry\.example\.test\/r\/1\)/,
    );
    assert.match(text, /Staging: the repo's `STAGING_URL` \(sha abc1234\)/);
    assert.doesNotMatch(text, /app-staging\.example\.test/);
    assert.match(text, /High-risk changes: #9 \(each had the full review panel/);
    assert.match(text, /still open:\n {2}- No rate limit on exports/);
    assert.match(text, /Launch note: Tell early users/);
    assert.match(
      text,
      /<summary>1 warning that doesn't block<\/summary>\n\n- docs: the README screenshot is out of date\n\n<\/details>\n/,
    );
    assert.match(text, /<summary>What the checks saw \(2\)<\/summary>\n\n- E2E: /);
    assert.match(text, /`apps\/api\/migrations\/0002_add_owner\.sql`: expand\/contract, reviewed/);
    assert.match(text, /redeploys v0\.1\.0 within 15 minutes/);
    assert.match(text, /`gh workflow run release\.yml -f ref=v0\.1\.0` \(you run this\)/);
    assert.match(text, /issues: #31/);
  });

  it('starts with what to read before merging, and keeps the long lists folded', () => {
    const text = renderDossier(INPUT);
    const top = text.slice(0, text.indexOf('\n## '));
    assert.match(top, /\*\*Ships:\*\* 2 changes, listed below\./);
    assert.match(
      top,
      /Read before merging:\*\* high-risk #9, 1 known risk, 1 launch note, 1 migration, ⚠ 1 factory file changed\./,
    );
    const many = renderDossier({ ...INPUT, warnings: ['a </details> tag', 'b'] });
    assert.match(many, /2 warnings that don't block/);
    assert.equal(many.match(/<\/details>/g)?.length, 2);
  });

  it('says at the top when drawn screens were not compared', () => {
    const top = (/** @type {any} */ drawn) =>
      /Read before merging:.*$/m.exec(renderDossier({ ...INPUT, drawn }))?.[0] ?? '';
    assert.match(top({ states: 4, compared: 0 }), /no drawn screen was compared with its picture/);
    assert.match(top({ states: 4, compared: 1 }), /3 of 4 drawn states not compared/);
    assert.match(top({ states: 4, compared: 3 }), /1 of 4 drawn states not compared/);
    for (const none of [undefined, { states: 4, compared: 4 }])
      assert.equal(top(none), top(undefined));
    assert.doesNotMatch(top(undefined), /drawn/);
    const input = readFileSync(
      new URL('../../plugins/factory/scripts/dossier.mjs', import.meta.url),
      'utf8',
    );
    assert.match(input, /result\.drawn && \{ drawn: result\.drawn \}/);
    assert.match(input, /result\.controls && \{ controls: result\.controls \}/);
  });

  it('says how many drawn controls worked, which were not tried and why, and which were dropped', () => {
    const comment = 'https://github.com/o/r/pull/41#issuecomment-9';
    const one = (/** @type {string} */ control, /** @type {string} */ reason) => ({
      ...{ control, does: 'pays for it', reason, note: 'a real card' },
    });
    const notTried = [
      one('list.a', 'payment'),
      one('list.b', 'account'),
      one('list.c', 'device'),
      {
        ...one('list.d', 'third-party'),
        ...{
          does: 'asks @team\n## Budget <!-- x',
          note: 'see #12 </details> ![x](https://x.test/y)',
        },
      },
    ];
    const dropped = [{ control: 'list.sold', does: 'shows the sold', issue: 12, comment }];
    const controls = { total: 7, worked: 3, notTried, dropped };
    const text = renderDossier({ ...INPUT, controls });
    assert.deepEqual(checkDossier(text), []);
    const evidence = text.split('\n## Evidence\n')[1].split('\n## ')[0];
    assert.match(evidence, /- Controls on the drawn screens: 3 of 7 worked when tried\.\n/);
    const [, tried, gone] = evidence.split(/- \*\*(?:Not tried|Dropped since the design):\*\*\n/);
    assert.match(tried, /- `list\.a` \(pays for it\): it needs a payment\. a real card\n/);
    assert.match(tried, /- `list\.b` .*: it needs a real account\./);
    assert.match(tried, /- `list\.c` .*: it needs a device\./);
    assert.match(
      tried,
      /- `list\.d` \(asks @\u200bteam ## Budget &lt;!-- x\): it needs another company\. see #\u200b12 &lt;\/details> !\u200b\[x\]\(https:\/\/x\.test\/y\)\n/,
    );
    assert.ok(
      gone.startsWith(
        `  - \`list.sold\` (shows the sold): [the owner's comment](${comment}), done in #12\n`,
      ),
      gone,
    );
    assert.match(text, /Read before merging:.*4 drawn controls not tried, 1 control dropped since/);

    const mail = [{ ...one('list.a', 'account'), note: 'needs qa1@example.com' }];
    const named = renderDossier({ ...INPUT, controls: { ...controls, notTried: mail } });
    assert.match(checkDossier(named).join(), /an email address/);

    const fine = renderDossier({
      ...INPUT,
      controls: { total: 2, worked: 2, notTried: [], dropped: [] },
    });
    assert.match(fine, /2 of 2 worked/);
    assert.doesNotMatch(fine, /Not tried|Dropped since|not tried/);
    assert.doesNotMatch(renderDossier(INPUT), /[Cc]ontrols/);
  });

  it('warns when the release changes factory files, and says None otherwise', () => {
    const text = renderDossier(INPUT);
    assert.match(
      text,
      /⚠ This release changes `\.claude\/settings\.json`: \[the diff\]\(https:\/\/github\.com\/o\/r\/compare\/main\.\.\.develop\)\. Check these before merging\./,
    );
    assert.ok(!text.includes('App.tsx'));
    const clean = renderDossier({ ...INPUT, changedFiles: ['apps/web/src/App.tsx'] });
    assert.match(clean, /## Factory files changed\n- None\n/);
    assert.deepEqual(
      factoryFiles([
        '.factory/hooks/guard.mjs',
        '.github/workflows/release.yml',
        'apps/extension/e2e/factory/extension.ts',
        'apps/extension/scripts/check-package.mjs',
        '.github/workflows/sentry-issues.yml',
        '.github/workflows/ci.yml',
        'spec/SPEC.md',
        'CONSTRAINTS.md',
        'docs/CONSTRAINTS.md',
        '.github/workflows/mobile-preview.yml',
        '.factory/product.json',
        'apps/mobile/eas.json',
        'apps/mobile/scripts/preview-report.mjs',
        'apps/mobile/src/factory/report.ts',
        'apps/mobile/.maestro/home.yaml',
      ]),
      [
        '.factory/hooks/guard.mjs',
        '.github/workflows/release.yml',
        'apps/extension/e2e/factory/extension.ts',
        'apps/extension/scripts/check-package.mjs',
        '.github/workflows/sentry-issues.yml',
        'spec/SPEC.md',
        'CONSTRAINTS.md',
        '.github/workflows/mobile-preview.yml',
        '.factory/product.json',
        'apps/mobile/eas.json',
        'apps/mobile/scripts/preview-report.mjs',
        'apps/mobile/src/factory/report.ts',
      ],
    );
  });

  it('handles a first release with nothing to roll back to and nothing else to report', () => {
    const text = renderDossier({
      ...INPUT,
      previousTag: '',
      ships: [],
      ciUrl: '',
      evidence: [],
      warnings: [],
      gate1Risks: [],
      notes: [],
      migrations: { files: [], reviewed: false },
      changedFiles: [],
      deferred: [],
    });
    assert.deepEqual(checkDossier(text), []);
    assert.match(text, /first release, so there's no earlier version to roll back to/);
    assert.ok(!text.includes('gh workflow run'));
    assert.match(text, /## Migrations\n- None\n/);
    assert.match(text, /still open: none\n/);
    assert.match(text, /Nothing deferred/);
    assert.match(text, /Read before merging:\*\* nothing in particular\./);
    assert.ok(!text.includes('<details>'));
  });

  it('budget line matches the ledger runs since the previous release', () => {
    const runs = [
      { startedAt: '2026-11-01T10:00:00Z', agentCalls: 99 },
      { startedAt: '2026-12-10T10:00:00Z', agentCalls: 10 },
      { startedAt: '2026-12-12T10:00:00Z', agentCalls: 96 },
      { startedAt: '2026-12-16T10:00:00Z', agentCalls: 20 },
    ];
    const budget = budgetFromRuns(runs, '2026-12-01T00:00:00Z', ESTIMATES);
    assert.equal(budget.calls, 126);
    assert.equal(budget.cap, 0.3);
    const text = renderDossier({ ...INPUT, budget });
    const share = Math.round((126 / ESTIMATES.weeklyAgentCalls) * 1000) / 10;
    assert.match(
      text,
      new RegExp(`~126 agent calls ≈ ${share}% of the weekly allowance \\(cap 30%\\)\\n`),
    );
    assert.equal(budgetFromRuns(runs, null, ESTIMATES).calls, 225);
    const over = renderDossier({ ...INPUT, budget: { calls: 300, share: 0.476, cap: 0.3 } });
    assert.match(over, /⚠ over the cap/);
  });
});

describe('renderDossier for an app', () => {
  const RUN = 'https://github.com/o/r/actions/runs/5';
  const SENTRY = 'Sentry is set up, but no test error was sent';
  /** @param {Partial<import('../../plugins/factory/scripts/lib/dossier.mjs').MobileRelease>} [mobile] @param {Partial<typeof INPUT>} [more] */
  const app = (mobile, more) =>
    renderDossier({
      ...INPUT,
      stagingUrl: '',
      evidence: [{ label: 'E2E', detail: '2/2 flows passed', url: RUN }],
      warnings: [SENTRY],
      migrations: { files: [], reviewed: false },
      ...more,
      mobile: {
        ...{ stores: ['ios', 'android'], previewUrl: RUN, expoProject: 'p', ascApp: '1' },
        ...mobile,
      },
    });

  it('says that merging sends it to testers on the chosen stores, and is read like the other', () => {
    for (const [stores, names] of /** @type {[string[], string][]} */ ([
      [['ios', 'android'], 'TestFlight and Google Play'],
      [['ios'], 'TestFlight'],
      [['android'], 'Google Play'],
    ])) {
      const text = app({ stores });
      const [first] = text.split('\n');
      assert.ok(
        first.startsWith(`**Merging this PR is Gate 2.** It sends v0.2.0 to testers on ${names}. `),
      );
      assert.deepEqual(checkDossier(text), []);
      assert.equal(dossierVersion(text), '0.2.0');
      assert.equal(/TestFlight/.test(text), stores.includes('ios'));
      assert.equal(/Google Play|Play Console/.test(text), stores.includes('android'));
    }
    for (const line of [
      'It sends v0.2.0 to testers.',
      'It sends v0.2.0 to testers on the App Store.',
    ])
      assert.equal(dossierVersion(`**Merging this PR is Gate 2.** ${line}`), null, line);
  });

  it('has the preview run, how to stop a bad build and the Sentry warning, and no way back', () => {
    for (const text of [app(), app({}, { previousTag: '' })]) {
      assert.ok(text.includes(`\n- Preview: [the run that ran the app](${RUN}) (sha abc1234)\n`));
      assert.match(text, /choose Expire Build/);
      assert.match(text, /choose Pause track/);
      assert.ok(text.includes(SENTRY));
      assert.doesNotMatch(text, /roll(s|ed)?[- ]?back|redeploy|staging|production|deploys/i);
    }
  });

  it('says what each store still needs', () => {
    assert.doesNotMatch(app(), /Before merging: /);
    assert.match(app(), /TestFlight: Apple can still hold or refuse the build/);
    assert.match(
      app({ expoProject: '', ascApp: '' }),
      /⚠ Before merging: Expo's project id .* and App Store Connect's app id .*Without them the release stops/,
    );
    assert.doesNotMatch(app({ stores: ['android'], ascApp: '' }), /App Store Connect/);
    assert.doesNotMatch(app(), /only by hand/);
    assert.match(app({}, { previousTag: '' }), /first release only by hand/);
  });

  it("lists every file of the owner's that it changes, in a repo from before the factory", () => {
    const changedFiles = [
      'js/app.js',
      'js2/x.js',
      'index.html',
      'package.json',
      'apps/mobile/src/a.ts',
    ];
    const text = app({ existing: ['js/', 'index.html', 'sw.js'] }, { changedFiles });
    assert.match(
      text,
      /⚠ It changes 4 files of your own, or that you share .*to whatever site `main` serves/,
    );
    assert.ok(text.includes('\n- `js/app.js`\n- `js2/x.js`\n- `index.html`\n- `package.json`\n'));
    assert.match(
      app({ existing: [] }, { changedFiles: ['apps/mobile/src/a.ts'] }),
      /changes none of your own files/,
    );
    assert.doesNotMatch(app({}, { changedFiles }), /your own/);
  });
});

describe('checkDossier', () => {
  it('catches a missing Gate 2 line, a missing or repeated section, and order', () => {
    const text = renderDossier(INPUT);
    assert.match(checkDossier(text.split('\n').slice(1).join('\n')).join(), /first line/);
    assert.match(checkDossier(text.replace('## Budget\n', '')).join(), /"## Budget" must appear/);
    assert.match(
      checkDossier(`${text}\n## Migrations\n- None\n`).join(),
      /exactly once \(found 2\)/,
    );
    const swapped = text
      .replace('## Budget', '## TMP')
      .replace('## Migrations', '## Budget')
      .replace('## TMP', '## Migrations');
    assert.match(checkDossier(swapped).join(), /out of order/);
  });

  it('refuses secrets and personal data: the PR is public', () => {
    const text = renderDossier(INPUT);
    for (const leak of [
      `ghp_${'a'.repeat(36)}`,
      `sk-ant-api03-${'b'.repeat(20)}`,
      `sntrys_${'c'.repeat(30)}`,
      ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' '), // split, so the repo's own scan passes
      `https://${'d'.repeat(32)}@o1.ingest.sentry.io/1`,
      'someone@example.com',
    ]) {
      assert.match(checkDossier(`${text}\n${leak}\n`).join(), /the PR is public/, leak);
    }
    assert.deepEqual(checkDossier(`${text}\n1+bot@users.noreply.github.com\n`), []);
  });
});

describe('sectionItems', () => {
  it('reads the Gate 1 PR known risks, treating "None." as none', () => {
    const body =
      '## Intent\n- x\n\n## Known risks\n- Risk A: fine for V1\n* Risk B\n\n## Budget\n- y\n';
    assert.deepEqual(sectionItems(body, 'Known risks'), ['Risk A: fine for V1', 'Risk B']);
    assert.deepEqual(sectionItems('## Known risks\nNone.\n', 'Known risks'), []);
    assert.deepEqual(sectionItems('## Known risks\r\n- None.\r\n', 'Known risks'), []);
    assert.deepEqual(sectionItems('no sections', 'Known risks'), []);
  });
});

describe('renderDossier for an extension', () => {
  const RUN = 'https://github.com/o/r/actions/runs/5';
  /** @param {{ sites: string[], permissions: string[] }} [added] @param {Partial<typeof INPUT>} [more] */
  const helper = (added = { sites: [], permissions: [] }, more = {}) =>
    renderDossier({
      ...{ ...INPUT, stagingUrl: '', ciUrl: RUN, migrations: { files: [], reviewed: false } },
      evidence: [{ label: 'E2E', detail: '4/4 flows passed', url: RUN }],
      warnings: [untried(RUN), 'docs: a typo'],
      ...more,
      extension: { name: 'page-helper', added },
    });

  it('says that merging publishes a zip and that no browser updates by itself', () => {
    const text = helper();
    assert.equal(
      text.split('\n')[0],
      "**Merging this PR is Gate 2.** It publishes v0.2.0 as a zip on GitHub. Browsers don't update by themselves.",
    );
    assert.deepEqual(checkDossier(text), []);
    assert.equal(dossierVersion(text), '0.2.0');
    assert.ok(
      text.includes('\n- Preview: built from `develop` and run in Chromium (sha abc1234)\n'),
    );
    assert.doesNotMatch(text, /staging|production|testers|store\b|roll(s|ed)?.?back|redeploy/i);
  });

  it('says once, before the first section, that the live site was not tested', () => {
    for (const text of [helper(), helper(undefined, { warnings: [] })]) {
      assert.equal(text.split("The live site wasn't tested").length, 2);
      assert.ok(text.indexOf("The live site wasn't tested") < text.indexOf('\n## '));
      assert.ok(text.includes(`at the bottom of ${RUN}`));
    }
    assert.match(helper(), /1 warning that doesn't block/);
  });

  it('lists the new access among the risks, or says that there is none', () => {
    const risks = (/** @type {string} */ text) =>
      text.split("## Risks and how they're handled")[1].split('\n## ')[0];
    const added = { sites: ['https://*.example.org/*'], permissions: ['alarms'] };
    const text = helper(added);
    assert.match(risks(text), /⚠ New access, that v0\.1\.0 didn't have:/);
    assert.match(risks(text), /Sites: `https:\/\/\*\.example\.org\/\*`/);
    assert.match(risks(text), /Permissions: `alarms`/);
    assert.match(text, /\*\*Read before merging:\*\* ⚠ new access/);
    assert.match(
      risks(helper()),
      /New access: none\. It has no site and no permission that v0\.1\.0/,
    );
    assert.match(risks(helper(added, { previousTag: '' })), /all new, as nothing was released/);
  });

  it('says how to install the version before, and that a first release has none', () => {
    const wrong = (/** @type {string} */ text) =>
      text.split('## If it goes wrong')[1].split('\n## ')[0];
    assert.match(wrong(helper()), /download `page-helper-v0\.1\.0\.zip` from \[v0\.1\.0\]/);
    assert.match(wrong(helper()), /nothing is published, nobody's version changes/);
    assert.match(wrong(helper(undefined, { previousTag: '' })), /There is no earlier version/);
  });
});

describe('dossier.mjs', () => {
  /** @type {string} */
  let dir;
  const pass = {
    status: 'pass',
    repo: 'o/r',
    sha: 'abc1234def',
    stagingUrl: STAGING,
    previousTag: '',
    migrations: [],
    blocking: [],
    warnings: [],
    evidence: [{ label: 'E2E', detail: '12/12 against staging', url: '' }],
    checks: [{ check: 'e2e', ran: true, blocking: 0 }],
    release: { version: '0.1.0', pr: 5, notes: [] },
    ciUrl: '',
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'factory-dossier-'));
    writeFileSync(
      join(dir, 'state.json'),
      JSON.stringify({
        issues: [
          { number: 1, title: 'Spec', state: 'closed', labels: ['factory:spec'] },
          {
            number: 2,
            title: 'Compile a screen',
            state: 'closed',
            labels: ['factory:task', 'risk:medium'],
            closedAt: '2026-12-15T10:00:00Z',
            stateReason: 'COMPLETED',
          },
          {
            number: 3,
            title: 'Dropped idea',
            state: 'closed',
            labels: ['factory:task', 'risk:low'],
            closedAt: '2026-12-15T11:00:00Z',
            stateReason: 'NOT_PLANNED',
          },
          { number: 4, title: 'Later', state: 'open', labels: ['factory:task', 'factory:planned'] },
        ],
        prs: [{ number: 5, state: 'MERGED', baseRefName: 'develop', headRefName: 'chore/x' }],
      }),
    );
    writeFileSync(join(dir, 'files.txt'), 'apps/web/src/a.ts\n');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** @param {any} result @param {string[]} extra */
  const run = (result, extra) => {
    writeFileSync(join(dir, 'result.json'), JSON.stringify(result));
    const out = spawnSync(
      process.execPath,
      [
        join(BIN, 'dossier.mjs'),
        '--result',
        join(dir, 'result.json'),
        '--files',
        join(dir, 'files.txt'),
        ...extra,
      ],
      {
        encoding: 'utf8',
        cwd: dir,
        env: {
          ...process.env,
          FACTORY_GH_BIN: STUB,
          GH_STUB_DIR: dir,
          FACTORY_DIR: join(dir, 'factory'),
          FACTORY_NOW: '2026-12-16T12:00:00Z',
        },
      },
    );
    return { status: out.status, json: out.stdout ? JSON.parse(out.stdout) : null, out };
  };
  const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));

  it('refuses a result that did not pass', () => {
    const failed = run({ ...pass, status: 'fail', blocking: [{ title: 'x' }] }, ['--publish']);
    assert.equal(failed.status, 1);
    assert.match(failed.json.problems[0], /never opens with a blocking finding/);
    assert.equal(state().prs.length, 1);
  });

  it("takes an app's stores and existing files from the settings on develop, and needs them", () => {
    const git = (/** @type {string[]} */ ...args) => {
      const user = [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        '-c',
        'commit.gpgsign=false',
      ];
      const out = spawnSync('git', [...user, ...args], { cwd: dir, encoding: 'utf8' });
      assert.equal(out.status, 0, out.stderr);
    };
    const mobile = { id: 'com.o.r', stores: ['android'], expoProject: 'p', ascApp: '' };
    const settings = { name: 'r', owner: 'o', factoryRepo: 'o/f', platforms: ['mobile'] };
    const url = 'https://github.com/o/r/actions/runs/5';
    const result = {
      ...pass,
      platform: 'mobile',
      stagingUrl: undefined,
      preview: { url, flows: [] },
    };
    /** @param {object} product */
    const from = (product) => {
      mkdirSync(join(dir, '.factory'), { recursive: true });
      writeFileSync(join(dir, '.factory', 'product.json'), JSON.stringify(product));
      git('add', '.factory');
      git('commit', '-qm', 'x');
      git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
      return run(result, []);
    };
    git('init', '-q');
    writeFileSync(join(dir, 'files.txt'), 'index.html\napps/mobile/src/a.ts\n');
    const good = from({ ...settings, mobile, existing: ['index.html'] });
    assert.equal(good.status, 0, good.out.stdout);
    assert.match(
      good.json.body,
      /^\*\*Merging this PR is Gate 2\.\*\* It sends v\S+ to testers on Google Play\./,
    );
    assert.ok(good.json.body.includes(`- Preview: [the run that ran the app](${url})`));
    assert.match(good.json.body, /It changes 1 file of your own[^]*- `index\.html`/);
    const without = from(settings);
    assert.equal(without.status, 1);
    assert.match(without.json.problems[0], /has no mobile settings/);
  });

  it("compares an extension's settings on develop with the last release's, and fails without them", () => {
    const git = (/** @type {string[]} */ ...args) => {
      const user = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
      const all = [...user, '-c', 'commit.gpgsign=false', ...args];
      const out = spawnSync('git', all, { cwd: dir, encoding: 'utf8' });
      assert.equal(out.status, 0, out.stderr);
    };
    const key = newExtensionKey();
    /** @param {string[]} sites */
    const commit = (sites, text = '') => {
      mkdirSync(join(dir, '.factory'), { recursive: true });
      const extension = text ? {} : extensionSettings(sites, [], key);
      const base = { name: 'r', owner: 'o', factoryRepo: 'o/f', platforms: ['extension'] };
      const file = join(dir, '.factory', 'product.json');
      writeFileSync(file, text || JSON.stringify({ ...base, extension }));
      git('add', '.factory');
      git('commit', '-qm', 'x');
      git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
    };
    git('init', '-q', '-b', 'main');
    git('init', '-q', '--bare', '-b', 'main', 'origin.git');
    git('remote', 'add', 'origin', pathToFileURL(join(dir, 'origin.git')).href);
    const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    const release = { tagName: 'v0.1.0', publishedAt: '2026-12-01T10:00:00Z', isDraft: false };
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...state, releases: [release] }));
    const path = join(dir, '.factory', 'preview', 'abc');
    const result = {
      ...{ ...pass, platform: 'extension', stagingUrl: undefined, previousTag: 'v0.1.0' },
      // As preview-extension.mjs prints them: only `dist` is a full path.
      preview: {
        path: '.factory/preview/abc',
        dist: `${path.replaceAll('\\', '/')}/apps/extension/dist`,
      },
      warnings: [
        `${join(path, 'apps', 'a.ts')} is odd`,
        `see ${path.replaceAll('\\', '/')}/README.md`,
        `${join(dir, 'src', 'b.ts')} too, in ${dir}`,
        `${dir.replaceAll('\\', '/').replace(/^([A-Z]):/i, (_, d) => `/${d.toLowerCase()}`)}/c.ts`,
        JSON.stringify({
          at: join(
            dir.replace(/^[A-Z]:/, (d) => d.toLowerCase()),
            'd.ts',
          ),
        }),
        `the log is in ${join(homedir(), 'logs', 'e.txt')}`,
        "browser-sweep: The live site wasn't tested for people signed out",
      ],
    };
    const ONE = 'https://www.example.com/*';
    const TWO = 'https://shop.example.org/*';

    commit([ONE]);
    const untagged = run(result, []);
    assert.equal(untagged.status, 1);
    assert.match(untagged.json.problems[0], /v0\.1\.0's settings can't be read/);

    git('push', '-q', 'origin', 'HEAD:main', 'HEAD:refs/tags/v0.1.0');
    commit([ONE, TWO]);
    const { status, json, out } = run(result, []);
    assert.equal(status, 0, out.stdout + out.stderr);
    assert.match(
      json.body,
      /- ⚠ New access, that v0\.1\.0 didn't have:\n {2}- Sites: `https:\/\/shop/,
    );
    // The PR is public, and the preview is in a folder of this machine.
    const folded = json.body.replaceAll(/[\\/]+/g, '/').toLowerCase();
    for (const folder of [dir, homedir()]) {
      const bare = folder
        .replaceAll(/[\\/]+/g, '/')
        .replace(/^[A-Z]:/i, '')
        .toLowerCase();
      assert.ok(!folded.includes(bare), `${bare} is in ${json.body}`);
    }
    assert.match(json.body, /src[\\/]b\.ts too, in the product's folder/);
    assert.match(json.body, /~\/logs[\\/]e\.txt/);
    // Only its own warning stands at the top, and a check's isn't it.
    assert.match(json.body, /The live site wasn't tested for people signed out/);
    assert.match(json.body, /apps[\\/]a\.ts is odd/);
    assert.match(json.body, /see README\.md/);

    // A spec PR that merged while Verify ran.
    git('commit', '-q', '--allow-empty', '-m', 'on main only');
    git('push', '-q', 'origin', 'HEAD:main');
    const behind = run(result, []);
    assert.equal(behind.status, 1);
    assert.match(behind.json.problems[0], /main has commits that develop doesn't/);

    commit([], '{');
    assert.equal(run(result, []).status, 1);
  });

  describe("a feature's release", () => {
    /** @type {object[]} */
    let later = [];
    beforeEach(() => void (later = []));
    /** @param {number} number @param {string} closedAt @param {string} [stateReason] */
    const closed = (number, closedAt, stateReason = 'COMPLETED') => ({
      ...{ number, title: `Issue ${number}`, state: 'closed', closedAt, stateReason },
      labels: ['factory:task', 'risk:low'],
    });
    const approval = { cycle: 'export', issues: [22, 23], buildBudget: 60 };
    /**
     * The spec PR (#20) merged on the 20th; v0.1.0 came before it and the hotfix v0.1.1 after.
     * @param {any} approved the approval file, or null for a spec PR without one
     * @param {{ releases?: object[], previousTag?: string, releasePrs?: object[] }} [options]
     */
    const whatShips = (approved, { releases, previousTag = 'v0.1.1', releasePrs = [] } = {}) => {
      const path = 'spec/cycles/export/approval.json';
      const files = approved ? [{ filename: path, status: 'added' }] : [];
      const content = Buffer.from(JSON.stringify(approved)).toString('base64');
      const issues = [
        closed(2, '2026-12-10T00:00:00Z'), // shipped in v0.1.0
        closed(18, '2026-12-17T00:00:00Z'), // a fix since, before the feature was planned
        closed(22, '2026-12-21T00:00:00Z'), // the feature, before the hotfix
        closed(23, '2026-12-23T00:00:00Z'), // and after it
        closed(24, '2026-12-23T00:00:00Z'), // found in Verify
        closed(25, '2026-12-23T00:00:00Z', 'NOT_PLANNED'),
        closed(26, '2026-12-23T00:00:00Z', 'DUPLICATE'),
        ...later,
      ];
      const spec = {
        ...{ number: 20, state: 'MERGED', baseRefName: 'main', headRefName: 'factory/spec-export' },
        ...{ mergeCommit: { oid: 'abc' }, mergedAt: '2026-12-20T00:00:00Z' },
        body: '## Known risks\n- Big files are slow',
      };
      const api = {
        'repos/o/r/pulls/20/files?per_page=100&page=1': files,
        [`repos/o/r/contents/${path}?ref=abc`]: { content },
      };
      const published = [
        { tagName: 'v0.2.0', isDraft: true, publishedAt: null },
        { tagName: 'v0.1.1', isDraft: false, publishedAt: '2026-12-22T00:00:00Z' },
        { tagName: 'v0.1.0', isDraft: false, publishedAt: '2026-12-15T00:00:00Z' },
      ];
      writeFileSync(
        join(dir, 'state.json'),
        JSON.stringify({
          issues,
          prs: [spec, ...releasePrs],
          api,
          releases: releases ?? published,
        }),
      );
      mkdirSync(join(dir, 'factory'), { recursive: true });
      const gates = { gate1: { pr: 20, state: 'passed', at: spec.mergedAt } };
      writeFileSync(join(dir, 'factory', 'ledger.json'), JSON.stringify({ gates, runs: [] }));
      const { status, json, out } = run({ ...pass, previousTag }, []);
      assert.equal(status, 0, out.stdout);
      const lines = json.body.split('## Evidence')[0].match(/^- #.*$/gm);
      return { lines, body: json.body };
    };

    it("lists all it ships, with the feature's issues marked, despite a hotfix", () => {
      const { lines, body } = whatShips(approval);
      assert.deepEqual(lines, [
        '- #18 Issue 18 (risk: low)',
        '- #22 Issue 22 (risk: low; in the spec PR)',
        '- #23 Issue 23 (risk: low; in the spec PR)',
        '- #24 Issue 24 (risk: low)',
      ]);
      assert.match(body, /- Big files are slow/);
    });

    it('gives the list as before without an approval, and for a first release', () => {
      assert.deepEqual(whatShips(null).lines, [
        '- #23 Issue 23 (risk: low)',
        '- #24 Issue 24 (risk: low)',
      ]);
      const first = whatShips(approval, { releases: [], previousTag: '' });
      assert.equal(first.lines.length, 5);
      assert.ok(!first.body.includes('in the spec PR'));
    });

    it('lists nothing again once the feature is out, but all of it if its release failed', () => {
      const releasePrs = [
        {
          ...{ number: 30, state: 'MERGED', baseRefName: 'main', headRefName: 'develop' },
          labels: ['factory:release'],
          ...{ createdAt: '2026-12-24T00:00:00Z', mergedAt: '2026-12-25T00:00:00Z' },
        },
      ];
      later = [closed(40, '2026-12-28T00:00:00Z')];
      const hotfixed = [
        { tagName: 'v0.1.1', isDraft: false, publishedAt: '2026-12-22T00:00:00Z' },
        { tagName: 'v0.1.0', isDraft: false, publishedAt: '2026-12-15T00:00:00Z' },
      ];
      const shipped = { tagName: 'v0.2.0', isDraft: false, publishedAt: '2026-12-25T01:00:00Z' };
      const releases = [shipped, ...hotfixed];
      const next = whatShips(approval, { releases, previousTag: 'v0.2.0', releasePrs });
      assert.deepEqual(next.lines, ['- #40 Issue 40 (risk: low)']);
      const failed = whatShips(approval, { releases: hotfixed, releasePrs });
      assert.equal(failed.lines.length, 5);
      // A hotfix after the feature ships nothing else that was waiting on develop.
      const hotfix = { tagName: 'v0.2.1', isDraft: false, publishedAt: '2026-12-29T00:00:00Z' };
      const after = { releases: [hotfix, ...releases], previousTag: 'v0.2.1', releasePrs };
      assert.deepEqual(whatShips(approval, after).lines, ['- #40 Issue 40 (risk: low)']);
      // A release PR into develop, or a release of something else, doesn't put the feature out.
      const wrongBase = [{ ...releasePrs[0], baseRefName: 'develop' }];
      assert.equal(whatShips(approval, { releases, releasePrs: wrongBase }).lines.length, 5);
      const other = [{ ...shipped, tagName: 'mobile-12' }, ...hotfixed];
      assert.equal(whatShips(approval, { releases: other, releasePrs }).lines.length, 5);
    });

    it('says when the approval cannot be used, and marks nothing', () => {
      const { lines, body } = whatShips({ ...approval, issues: [] });
      assert.equal(lines.length, 4, 'as many as with one');
      assert.ok(!body.includes('in the spec PR'));
      assert.match(body, /- the approved issues can't be marked: .*approval\.json is wrong/);
    });
  });

  it('replaces an open release PR from before the spec PR merged', () => {
    mkdirSync(join(dir, 'factory'));
    const old = {
      ...{ number: 30, state: 'OPEN', baseRefName: 'main', headRefName: 'develop' },
      ...{ labels: ['factory:release'], createdAt: '2026-12-19T00:00:00Z' },
    };
    const spec = {
      number: 20,
      state: 'MERGED',
      baseRefName: 'main',
      headRefName: 'factory/spec-x',
    };
    const prs = [{ ...spec, mergedAt: '2026-12-20T00:00:00Z' }, old];
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ issues: [], prs }));
    const gates = { gate1: { pr: 20, state: 'passed', at: '2026-12-20T00:00:00Z' } };
    writeFileSync(join(dir, 'factory', 'ledger.json'), JSON.stringify({ gates, runs: [] }));
    const { status, json, out } = run(pass, ['--publish', '--out', join(dir, 'dossier.md')]);
    assert.equal(status, 0, out.stdout);
    assert.deepEqual([json.created, json.pr], [true, 31]);
    assert.match(json.warnings[0], /closed release PR #30, opened before the spec PR/);
    assert.equal(state().prs.find((/** @type {any} */ p) => p.number === 30).state, 'CLOSED');
  });

  it('opens the release PR once, then updates it, and records gate2 pending', () => {
    mkdirSync(join(dir, 'factory'));
    const init = spawnSync(
      process.execPath,
      [join(BIN, 'ledger.mjs'), 'init', '--product', 'demo', '--repo', 'o/r', '--platforms', 'web'],
      { encoding: 'utf8', cwd: dir, env: { ...process.env, FACTORY_DIR: join(dir, 'factory') } },
    );
    assert.equal(init.status, 0, init.stderr);

    const first = run(pass, ['--publish', '--out', join(dir, 'dossier.md')]);
    assert.equal(first.status, 0, first.out.stderr + first.out.stdout);
    assert.equal(first.json.created, true);
    assert.equal(first.json.pr, 6);
    assert.deepEqual(first.json.warnings, []);
    const pr = state().prs.find((/** @type {any} */ p) => p.number === 6);
    assert.equal(pr.baseRefName, 'main');
    assert.equal(pr.headRefName, 'develop');
    assert.equal(pr.title, 'Release v0.1.0');
    assert.deepEqual(pr.labels, ['factory:release']);
    assert.match(pr.body, /- #2 Compile a screen \(risk: medium\)/);
    assert.ok(!pr.body.includes('Dropped idea'));
    assert.match(pr.body, /issues: #4/);
    assert.equal(readFileSync(join(dir, 'dossier.md'), 'utf8'), pr.body);
    const ledger = JSON.parse(readFileSync(join(dir, 'factory', 'ledger.json'), 'utf8'));
    assert.deepEqual(
      [ledger.gates.gate2.state, ledger.gates.gate2.pr, ledger.stage],
      ['pending', 6, 'gate2'],
    );

    const again = run({ ...pass, warnings: ['a late warning'] }, ['--publish']);
    assert.equal(again.status, 0);
    assert.equal(again.json.created, false);
    assert.equal(state().prs.length, 2);
    assert.match(state().prs[1].body, /a late warning/);

    const check = spawnSync(
      process.execPath,
      [join(BIN, 'dossier.mjs'), '--check', join(dir, 'dossier.md')],
      {
        encoding: 'utf8',
      },
    );
    assert.equal(check.status, 0, check.stdout);
    assert.equal(JSON.parse(check.stdout).version, '0.1.0');
  });

  it('prints the dossier without publishing, and --check fails a broken one', () => {
    const printed = run(pass, []);
    assert.equal(printed.status, 0, printed.out.stderr);
    assert.equal(printed.json.pr, null);
    assert.match(printed.json.body, /## What ships/);
    writeFileSync(join(dir, 'broken.md'), '## What ships\n');
    const check = spawnSync(
      process.execPath,
      [join(BIN, 'dossier.mjs'), '--check', join(dir, 'broken.md')],
      {
        encoding: 'utf8',
      },
    );
    assert.equal(check.status, 1);
    assert.ok(JSON.parse(check.stdout).problems.length > 3);
  });
});

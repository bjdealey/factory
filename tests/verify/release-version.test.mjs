// @ts-check
// T44: the version bump: semver rules for 0.x, the CHANGELOG entry, and running it twice.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  bumpFor,
  changelogEntry,
  fromMerges,
  nextVersion,
  setPackageVersion,
  updateChangelog,
} from '../../plugins/factory/bin/release-version.mjs';

const SCRIPT = fileURLToPath(
  new URL('../../plugins/factory/bin/release-version.mjs', import.meta.url),
);

/** @param {string} subject @param {string} [body] */
const c = (subject, body = '') => ({ subject, body });

describe('bumpFor and nextVersion', () => {
  it('0.x: minor for features or breaking changes, patch for fixes only', () => {
    assert.equal(bumpFor([c('fix: a'), c('feat(web): b')], 0), 'minor');
    assert.equal(bumpFor([c('fix: a'), c('chore: b')], 0), 'patch');
    assert.equal(bumpFor([c('feat!: drop the v1 API')], 0), 'minor');
    assert.equal(bumpFor([c('refactor: x', 'BREAKING CHANGE: renamed')], 0), 'minor');
    assert.equal(bumpFor([], 0), 'none');
  });

  it('from 1.0, breaking changes bump the major version', () => {
    assert.equal(bumpFor([c('feat!: drop the v1 API')], 1), 'major');
    assert.equal(nextVersion('1.4.2', 'v1.4.2', [c('feat!: x')]).version, '2.0.0');
  });

  it('first release: 0.0.0 becomes 0.1.0 when it has a feature, and stays bumped', () => {
    assert.equal(
      nextVersion('0.1.0', '', [c('feat: x'), c('chore: release v0.1.0')]).changed,
      false,
    );
    assert.deepEqual(nextVersion('0.0.0', '', [c('feat: compile a screen')]), {
      version: '0.1.0',
      bump: 'minor',
      changed: true,
    });
  });

  it('bumps from the last tag, and keeps a version that is already ahead of it', () => {
    assert.equal(nextVersion('0.1.0', 'v0.1.0', [c('fix: x')]).version, '0.1.1');
    assert.equal(nextVersion('0.1.0', 'v0.1.0', [c('feat: x')]).version, '0.2.0');
    assert.deepEqual(nextVersion('0.2.0', 'v0.1.0', [c('feat: x')]), {
      version: '0.2.0',
      bump: 'none',
      changed: false,
    });
    assert.equal(nextVersion('0.1.0', 'v0.1.0', []).changed, false);
  });

  it('never reuses a version that reached main without a tag (it failed or rolled back)', () => {
    assert.deepEqual(nextVersion('0.0.2', 'v0.0.1', [c('fix: x')], '0.0.2'), {
      version: '0.0.3',
      bump: 'patch',
      changed: true,
    });
    // A first release that never got a tag is spent too.
    assert.equal(nextVersion('0.0.1', '', [c('fix: x')], '0.0.1').version, '0.0.2');
    // Already bumped past it: kept.
    assert.equal(nextVersion('0.0.3', 'v0.0.1', [c('fix: x')], '0.0.2').changed, false);
  });
});

describe('CHANGELOG', () => {
  const commits = [
    c('feat(web): compile a screen (#12)'),
    c('fix: handle an empty screen (#14)'),
    c('perf: cache parsed components'),
    c('chore: release v0.0.9'),
    c('ci: cache pnpm'),
    c('docs: README'),
  ];

  it('groups features, fixes and other changes, leaving chores out', () => {
    const entry = changelogEntry('0.1.0', '2026-12-16', commits);
    assert.equal(
      entry,
      [
        '## [0.1.0] - 2026-12-16',
        '',
        '### Added',
        '',
        '- compile a screen (#12)',
        '',
        '### Fixed',
        '',
        '- handle an empty screen (#14)',
        '',
        '### Changed',
        '',
        '- cache parsed components',
        '',
      ].join('\n'),
    );
    assert.match(changelogEntry('0.1.1', '2026-12-16', [c('chore: x')]), /Maintenance only/);
  });

  it('creates the file, adds new entries on top, and never adds one twice', () => {
    const first = updateChangelog(null, '0.1.0', changelogEntry('0.1.0', '2026-12-16', commits));
    assert.match(first, /^# Changelog\n/);
    assert.match(first, /## \[0\.1\.0\]/);
    const second = updateChangelog(
      first,
      '0.2.0',
      changelogEntry('0.2.0', '2026-12-20', [c('feat: y')]),
    );
    assert.ok(second.indexOf('## [0.2.0]') < second.indexOf('## [0.1.0]'));
    assert.equal(updateChangelog(second, '0.2.0', 'anything'), second);
  });

  it('reads a PR merged with a merge commit by its title, leaving branch merges and release PRs out', () => {
    const merged = fromMerges([
      c('Merge pull request #13 from acme/develop', 'Release v0.0.2'),
      c('Merge pull request #7 from acme/feat/tags', 'feat: tag a todo\n\nLong description'),
      c('Merge pull request #8 from acme/fix/x', 'fix: empty tags (#8)'),
      c("Merge branch 'main' into develop"),
      c("Merge remote-tracking branch 'origin/main' into develop"),
      c('Merge pull request #9 from acme/y'),
      c('fix: squash-merged as usual (#10)'),
    ]);
    assert.deepEqual(
      merged.map((m) => m.subject),
      [
        'feat: tag a todo (#7)',
        'fix: empty tags (#8)',
        'Merge pull request #9 from acme/y',
        'fix: squash-merged as usual (#10)',
      ],
    );
    assert.equal(bumpFor(merged.slice(0, 1), 0), 'minor');
    assert.equal(bumpFor(fromMerges([c("Merge branch 'main' into develop")]), 0), 'none');
  });

  it(
    "writes a CHANGELOG that passes the product's Prettier",
    { skip: process.env.FACTORY_TEST_TOOLCHAIN === '1' },
    async () => {
      const prettier = await import('prettier');
      const config = JSON.parse(
        readFileSync(
          fileURLToPath(
            new URL('../../plugins/factory/templates/common/.prettierrc.json', import.meta.url),
          ),
          'utf8',
        ),
      );
      const first = updateChangelog(null, '0.1.0', changelogEntry('0.1.0', '2026-12-16', commits));
      const second = updateChangelog(
        first,
        '0.1.1',
        changelogEntry('0.1.1', '2026-12-20', [c('chore: x')]),
      );
      for (const text of [first, second]) {
        assert.ok(await prettier.check(text, { ...config, filepath: 'CHANGELOG.md' }), text);
      }
    },
  );

  it('sets package.json version without reformatting it', () => {
    const text = '{\n  "name": "demo",\n  "version": "0.0.0",\n  "private": true\n}\n';
    assert.equal(setPackageVersion(text, '0.1.0'), text.replace('0.0.0', '0.1.0'));
    assert.throws(() => setPackageVersion('{"name":"x"}', '0.1.0'), /no "version"/);
  });
});

describe('release-version.mjs in a git checkout', () => {
  /** @type {string} */
  let dir;
  /** @param {string[]} args */
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  /** @param {string} message */
  const commit = (message) => git(['commit', '--allow-empty', '-q', '-m', message]);
  /** @param {string[]} args */
  const run = (args) => {
    const r = spawnSync(process.execPath, [SCRIPT, '--date', '2026-12-16', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
    return { status: r.status, json: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'factory-release-version-'));
    git(['init', '-q', '-b', 'develop']);
    git(['config', 'user.email', 'factory@users.noreply.github.com']);
    git(['config', 'user.name', 'factory test']);
    git(['config', 'commit.gpgsign', 'false']);
    git(['config', 'tag.gpgsign', 'false']);
    writeFileSync(join(dir, 'package.json'), '{\n  "name": "demo",\n  "version": "0.0.0"\n}\n');
    git(['add', '.']);
    commit('chore: scaffold');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('first release: prints the plan, then writes package.json and CHANGELOG.md once', () => {
    commit('feat: compile a screen (#2)');
    const dry = run([]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.deepEqual([dry.json.previous, dry.json.version, dry.json.changed], ['', '0.1.0', true]);
    assert.match(readFileSync(join(dir, 'package.json'), 'utf8'), /"0\.0\.0"/);

    const wrote = run(['--write']);
    assert.equal(wrote.status, 0, wrote.stderr);
    assert.match(readFileSync(join(dir, 'package.json'), 'utf8'), /"version": "0\.1\.0"/);
    const log = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8');
    assert.match(log, /## \[0\.1\.0\] - 2026-12-16\n\n### Added\n\n- compile a screen \(#2\)/);

    git(['add', '.']);
    commit('chore: release v0.1.0');
    const again = run(['--write']);
    assert.deepEqual([again.json.version, again.json.changed], ['0.1.0', false]);
    assert.equal(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), log);
  });

  it('after a release: bumps from the newest tag using only the commits since it', () => {
    commit('feat: compile a screen');
    writeFileSync(join(dir, 'package.json'), '{\n  "name": "demo",\n  "version": "0.1.0"\n}\n');
    git(['add', '.']);
    commit('chore: release v0.1.0');
    git(['tag', 'v0.1.0']);
    commit('fix: handle an empty screen (#14)');
    const out = run([]);
    assert.deepEqual(
      [out.json.previous, out.json.version, out.json.bump],
      ['v0.1.0', '0.1.1', 'patch'],
    );
    assert.ok(!out.json.entry.includes('compile a screen'));
  });

  for (const sync of ['fast-forward', 'merge commit']) {
    it(`after a rolled-back release (sync-develop by ${sync}): bumps past it, from what came since`, () => {
      /** @param {string} version */
      const setVersion = (version) => {
        writeFileSync(
          join(dir, 'package.json'),
          `{\n  "name": "demo",\n  "version": "${version}"\n}\n`,
        );
        git(['add', '.']);
      };
      commit('feat: compile a screen');
      setVersion('0.1.0');
      commit('chore: release v0.1.0');
      git(['tag', 'v0.1.0']);
      git(['branch', 'main']);
      commit('fix: break production (#14)');
      setVersion('0.1.1');
      commit('chore: release v0.1.1 (#15)');
      // The owner merges the release PR; it rolls back, so v0.1.1 gets no tag.
      git(['checkout', '-q', 'main']);
      git([
        'merge',
        '-q',
        '--no-ff',
        'develop',
        '-m',
        'Merge pull request #13 from acme/develop',
        '-m',
        'Release v0.1.1',
      ]);
      git(['checkout', '-q', 'develop']);
      if (sync === 'merge commit') {
        commit('docs: a note merged meanwhile (#17)');
        git(['merge', '-q', '--no-ff', 'main', '-m', "Merge branch 'main' into develop"]);
      } else git(['merge', '-q', '--ff-only', 'main']);
      commit('fix: production reports its SHA again (#16)');

      const out = run([]);
      assert.equal(out.status, 0, out.stderr);
      assert.deepEqual(
        [out.json.previous, out.json.attempted, out.json.current, out.json.version, out.json.bump],
        ['v0.1.0', '0.1.1', '0.1.1', '0.1.2', 'patch'],
      );
      assert.match(out.json.entry, /- production reports its SHA again \(#16\)/);
      assert.ok(!out.json.entry.includes('break production'), out.json.entry);
      assert.ok(!out.json.entry.includes('Release v0.1.1'), out.json.entry);
    });
  }

  it('exits 2 on bad usage', () => {
    assert.equal(run(['--date', 'tomorrow']).status, 2);
    assert.equal(run(['--nope']).status, 2);
  });
});

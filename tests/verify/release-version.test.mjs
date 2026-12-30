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
  oldGitError,
  setPackageVersion,
  updateChangelog,
} from '../../plugins/factory/scripts/release-version.mjs';

const SCRIPT = fileURLToPath(
  new URL('../../plugins/factory/scripts/release-version.mjs', import.meta.url),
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

describe('oldGitError', () => {
  it('says which git is needed when the one found is older than 2.38', () => {
    for (const found of ['2.28.0', '2.37.1 (Apple Git-137.1)', '1.9.5.windows.1']) {
      const version = found.split(' ')[0]?.replace('.windows.1', '');
      assert.equal(
        oldGitError(`git version ${found}\n`),
        `git 2.38 or newer is needed (found ${version})`,
      );
    }
    for (const found of ['2.38.0', '2.56.1.windows.2', '3.0.0']) {
      assert.equal(oldGitError(`git version ${found}\n`), '');
    }
    assert.equal(oldGitError('something else'), '');
  });
});

describe('release-version.mjs in a git checkout', () => {
  /** @type {string} */
  let dir;
  /** @param {string[]} args */
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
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

  // The release PR squash-merged, as GitHub does it. Every commit here changes a file of its own,
  // since what a squash commit shipped can only be told from its content.
  describe('squash-merged releases', () => {
    /** @param {string} message @param {string} file */
    const change = (message, file) => {
      writeFileSync(join(dir, file), `${message}\n`);
      git(['add', '.']);
      commit(message);
    };
    /** @param {string} version */
    const bump = (version) => {
      writeFileSync(
        join(dir, 'package.json'),
        `{\n  "name": "demo",\n  "version": "${version}"\n}\n`,
      );
      git(['add', '.']);
      commit(`chore: bump version to ${version}`);
    };
    /**
     * Squash-merges the release PR into main; a release that failed or rolled back gets no tag.
     * @param {string} version @param {{ from?: string, tag?: boolean }} [options] from: the
     *   develop commit the PR's content was fixed at
     */
    const release = (version, { from = 'develop', tag = true } = {}) => {
      git(['checkout', '-q', 'main']);
      git(['merge', '-q', '--squash', from]);
      commit(`Release v${version} (#9)`);
      if (tag) git(['tag', `v${version}`]);
      git(['checkout', '-q', 'develop']);
    };
    const syncDevelop = () =>
      git([
        'merge',
        '-q',
        '--no-ff',
        'main',
        '-m',
        "Merge remote-tracking branch 'origin/main' into develop",
      ]);
    /** A hotfix PR merged straight into main and tagged. @param {string} merge how it was merged */
    const hotfix = (merge, version = '') => {
      git(['checkout', '-q', '-b', 'claude/fix-1', 'main']);
      change('fix: the hotfix', 'hotfix.txt');
      if (version) bump(version);
      git(['checkout', '-q', 'main']);
      if (merge === 'squash') {
        git(['merge', '-q', '--squash', 'claude/fix-1']);
        commit('fix: the hotfix (#8)');
      } else {
        const subject = 'Merge pull request #8 from acme/claude/fix-1';
        git(['merge', '-q', '--no-ff', 'claude/fix-1', '-m', subject, '-m', 'fix: the hotfix']);
      }
      git(['tag', `v${version || '0.1.1'}`]);
      git(['checkout', '-q', 'develop']);
    };
    /** @param {string} version @param {string} heading @param {string[]} items */
    const entryOf = (version, heading, ...items) =>
      `## [${version}] - 2026-12-16\n\n### ${heading}\n\n${items.map((i) => `- ${i}\n`).join('')}`;
    const plan = () => {
      const out = run([]);
      assert.equal(out.status, 0, out.stderr);
      return out.json;
    };

    beforeEach(() => {
      git(['branch', 'main']);
      change('feat: compile a screen (#2)', 'a.txt');
      bump('0.1.0');
      release('0.1.0');
      syncDevelop();
    });

    it('counts only what merged since the release, release after release', () => {
      change('fix: handle an empty screen (#14)', 'b.txt');
      let out = plan();
      assert.deepEqual([out.previous, out.version, out.bump], ['v0.1.0', '0.1.1', 'patch']);
      assert.equal(out.entry, entryOf('0.1.1', 'Fixed', 'handle an empty screen (#14)'));

      bump('0.1.1');
      release('0.1.1');
      syncDevelop();
      assert.deepEqual([plan().version, plan().changed], ['0.1.1', false]);
      change('fix: a later one (#16)', 'c.txt');
      out = plan();
      assert.deepEqual([out.previous, out.version], ['v0.1.1', '0.1.2']);
      assert.equal(out.entry, entryOf('0.1.2', 'Fixed', 'a later one (#16)'));
    });

    it("counts a commit that landed after the release PR's content, before the sync merge", () => {
      change('fix: in the release (#14)', 'b.txt');
      bump('0.1.1');
      const cut = git(['rev-parse', 'HEAD']);
      change('feat: merged while the release PR was open (#15)', 'c.txt');
      release('0.1.1', { from: cut });
      syncDevelop();
      const out = plan();
      assert.deepEqual([out.previous, out.version, out.bump], ['v0.1.1', '0.2.0', 'minor']);
      assert.equal(
        out.entry,
        entryOf('0.2.0', 'Added', 'merged while the release PR was open (#15)'),
      );
    });

    for (const tag of ['no tag', 'a hotfix tagged after it']) {
      it(`a release that failed (${tag}): its content isn't counted again`, () => {
        change('fix: break production (#14)', 'b.txt');
        bump('0.1.1');
        release('0.1.1', { tag: false });
        syncDevelop();
        if (tag !== 'no tag') {
          hotfix('squash', '0.1.2');
          syncDevelop();
        }
        change('fix: production reports its SHA again (#16)', 'c.txt');
        const out = plan();
        assert.deepEqual(
          [out.previous, out.attempted, out.version],
          tag === 'no tag' ? ['v0.1.0', '0.1.1', '0.1.2'] : ['v0.1.2', '', '0.1.3'],
        );
        assert.equal(
          out.entry,
          entryOf(out.version, 'Fixed', 'production reports its SHA again (#16)'),
        );
      });
    }

    for (const merge of ['squash', 'merge commit']) {
      it(`after a hotfix (${merge}): unreleased commits still count, released ones don't`, () => {
        change('feat: not released yet (#15)', 'b.txt');
        hotfix(merge, '0.1.1');
        syncDevelop();
        const out = plan();
        assert.deepEqual([out.previous, out.version], ['v0.1.1', '0.2.0']);
        assert.equal(out.entry, entryOf('0.2.0', 'Added', 'not released yet (#15)'));
      });
    }

    it('after a hotfix with nothing else unreleased: nothing to release', () => {
      hotfix('squash', '0.1.1');
      syncDevelop();
      assert.deepEqual([plan().version, plan().changed], ['0.1.1', false]);
    });

    // Several develop commits can give a release's tree: commits that net to nothing, and the sync
    // merge itself. None of them may hide a commit that didn't ship.
    /** @param {string} message undoes the previous commit */
    const revert = (message) => {
      git(['revert', '--no-commit', 'HEAD']);
      commit(message);
    };

    it('a failed release, then a retry that changes no file: the spent version is not reused', () => {
      change('fix: break production (#14)', 'b.txt');
      bump('0.1.1');
      release('0.1.1', { tag: false });
      syncDevelop();
      commit('fix: retry the release (#16)');
      const out = plan();
      assert.deepEqual([out.attempted, out.version, out.changed], ['0.1.1', '0.1.2', true]);
      assert.equal(out.entry, entryOf('0.1.2', 'Fixed', 'retry the release (#16)'));
    });

    it('counts a commit that changes no file, merged before the sync merge', () => {
      change('fix: in the release (#14)', 'b.txt');
      bump('0.1.1');
      const cut = git(['rev-parse', 'HEAD']);
      commit('feat: switched on by a variable (#15)');
      release('0.1.1', { from: cut });
      syncDevelop();
      change('fix: after it (#16)', 'c.txt');
      const out = plan();
      assert.deepEqual([out.version, out.bump], ['0.2.0', 'minor']);
      assert.match(out.entry, /- switched on by a variable \(#15\)/);
      assert.match(out.entry, /- after it \(#16\)/);
      assert.ok(!out.entry.includes('in the release'), out.entry);
    });

    it('counts a feature and its revert, both merged after the release', () => {
      change('feat: a trial (#15)', 'b.txt');
      revert('revert: the trial (#16)');
      const out = plan();
      assert.deepEqual([out.version, out.bump], ['0.2.0', 'minor']);
      assert.match(out.entry, /- a trial \(#15\)/);
      assert.match(out.entry, /- the trial \(#16\)/);
    });

    it('counts a revert of what the release ships, merged before the sync merge', () => {
      change('feat: in the release (#15)', 'b.txt');
      bump('0.2.0');
      const cut = git(['rev-parse', 'HEAD']);
      git(['rm', '-q', 'b.txt']);
      commit('revert: take it out again (#16)');
      release('0.2.0', { from: cut });
      syncDevelop();
      const out = plan();
      assert.deepEqual([out.previous, out.version], ['v0.2.0', '0.2.1']);
      assert.equal(out.entry, entryOf('0.2.1', 'Changed', 'take it out again (#16)'));
    });

    it('after a hotfix: a feature and its revert that never shipped still count', () => {
      change('feat: a trial (#15)', 'b.txt');
      revert('revert: the trial (#16)');
      hotfix('squash', '0.1.1');
      syncDevelop();
      const out = plan();
      assert.deepEqual([out.previous, out.version], ['v0.1.1', '0.2.0']);
      assert.match(out.entry, /- a trial \(#15\)/);
      assert.match(out.entry, /- the trial \(#16\)/);
    });

    it('after a hotfix also committed on develop: what never shipped still counts', () => {
      commit('feat: switch it on (#15)');
      change('fix: the hotfix', 'hotfix.txt');
      bump('0.1.1');
      hotfix('squash', '0.1.1');
      syncDevelop();
      const out = plan();
      assert.deepEqual([out.previous, out.version], ['v0.1.1', '0.2.0']);
      assert.match(out.entry, /- switch it on \(#15\)/);
    });

    it('counts a revert of the whole release and its reapply, merged before the sync', () => {
      change('feat: in the release (#15)', 'b.txt');
      bump('0.2.0');
      const cut = git(['rev-parse', 'HEAD']);
      git(['revert', '--no-commit', 'HEAD~2..HEAD']);
      commit('revert: the release (#16)');
      git(['revert', '--no-commit', 'HEAD']);
      commit('revert: bring it back (#17)');
      release('0.2.0', { from: cut });
      syncDevelop();
      const out = plan();
      assert.deepEqual([out.previous, out.version], ['v0.2.0', '0.2.1']);
      assert.equal(
        out.entry,
        entryOf('0.2.1', 'Changed', 'bring it back (#17)', 'the release (#16)'),
      );
    });

    for (const subject of ['chore: redeploy', 'Release v0.1.2 (#10)']) {
      it(`a tagged commit on main that changes no file (${subject}) repeats nothing`, () => {
        change('fix: in the release (#14)', 'b.txt');
        bump('0.1.1');
        release('0.1.1');
        syncDevelop();
        git(['checkout', '-q', 'main']);
        commit(subject);
        git(['tag', 'v0.1.2']);
        git(['checkout', '-q', 'develop']);
        syncDevelop();
        change('fix: after it (#16)', 'c.txt');
        const out = plan();
        assert.equal(out.previous, 'v0.1.2');
        assert.equal(out.entry, entryOf(out.version, 'Fixed', 'after it (#16)'));
      });
    }

    it("finds the release's content when main had a hotfix develop didn't", () => {
      change('feat: in the release (#15)', 'b.txt');
      bump('0.2.0');
      hotfix('squash');
      release('0.2.0');
      syncDevelop();
      change('fix: after it (#16)', 'c.txt');
      const out = plan();
      assert.deepEqual([out.previous, out.version], ['v0.2.0', '0.2.1']);
      assert.equal(out.entry, entryOf('0.2.1', 'Fixed', 'after it (#16)'));
    });
  });

  it('after a release merged with a merge commit: counts what came since the tag', () => {
    git(['branch', 'main']);
    commit('feat: compile a screen (#2)');
    git(['checkout', '-q', 'main']);
    const subject = 'Merge pull request #9 from acme/develop';
    git(['merge', '-q', '--no-ff', 'develop', '-m', subject, '-m', 'Release v0.1.0']);
    git(['tag', 'v0.1.0']);
    git(['checkout', '-q', 'develop']);
    commit('fix: merged while the release PR was open (#14)');
    git(['merge', '-q', '--no-ff', 'main', '-m', "Merge branch 'main' into develop"]);
    const out = run([]);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.json.previous, 'v0.1.0');
    assert.ok(!out.json.entry.includes('compile a screen'), out.json.entry);
    assert.match(out.json.entry, /- merged while the release PR was open \(#14\)/);
  });

  it('exits 2 on bad usage', () => {
    assert.equal(run(['--date', 'tomorrow']).status, 2);
    assert.equal(run(['--nope']).status, 2);
  });
});

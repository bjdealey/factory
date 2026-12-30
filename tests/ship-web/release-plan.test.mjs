// @ts-check
// T29: release.yml's plan job (templates/common/scripts/release-plan.mjs), against a real git repo:
// what each push or redeploy deploys, what it rolls back to, and what it refuses.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';

const SCRIPT = join(TEMPLATES_DIR, 'common', 'scripts', 'release-plan.mjs');
const { PlanError, compareTags, plan } = await import(pathToFileURL(SCRIPT).href);

/** @type {string} */
let repo;
/** @param {string[]} args */
const git = (args) =>
  execFileSync(
    'git',
    ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    {
      cwd: repo,
      encoding: 'utf8',
    },
  ).trim();

/**
 * Commits package.json at a version (and a file, so each commit differs).
 * @param {string} version
 */
function commit(version) {
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'p', version }) + '\n');
  writeFileSync(join(repo, 'change.txt'), `${version} ${Math.random()}\n`);
  git(['add', '-A']);
  git(['commit', '-q', '-m', `v${version}`]);
  return git(['rev-parse', 'HEAD']);
}

/** @param {string} sha */
const push = (sha) => plan({ event: 'push', sha, cwd: repo });

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'factory-release-plan-'));
  git(['init', '-q', '-b', 'main']);
});
after(() => rmSync(repo, { recursive: true, force: true }));

describe('release-plan.mjs', () => {
  /** @type {Record<string, string>} */
  const shas = {};

  it('deploys nothing at 0.0.0 (the repo’s first push)', () => {
    shas.initial = commit('0.0.0');
    const p = push(shas.initial);
    assert.equal(p.deploy, 'false');
    assert.match(p.reason, /nothing is released yet/);
  });

  it('releases the first version with nothing to roll back to', () => {
    shas.v010 = commit('0.1.0');
    const p = push(shas.v010);
    assert.deepEqual(
      {
        deploy: p.deploy,
        mode: p.mode,
        sha: p.sha,
        tag: p.tag,
        tagged: p.tagged,
        previous: p.previous,
      },
      {
        deploy: 'true',
        mode: 'release',
        sha: shas.v010,
        tag: 'v0.1.0',
        tagged: 'false',
        previous: '',
      },
    );
    git(['tag', 'v0.1.0', shas.v010]);
  });

  it('re-running a released commit deploys it again without tagging', () => {
    const p = push(shas.v010);
    assert.equal(p.deploy, 'true');
    assert.equal(p.tagged, 'true');
  });

  it('rolls back to the latest earlier release, by version not by name', () => {
    shas.v090 = commit('0.9.0');
    git(['tag', 'v0.9.0']);
    shas.v0100 = commit('0.10.0');
    const p = push(shas.v0100);
    assert.equal(p.tag, 'v0.10.0');
    assert.equal(p.previous, 'v0.9.0');
    assert.equal(p.previous_sha, shas.v090);
    assert.equal(p.previous_version, '0.9.0');
    git(['tag', 'v0.10.0']);
  });

  it('refuses a version that’s already released from another commit', () => {
    const unbumped = commit('0.10.0');
    assert.throws(
      () => push(unbumped),
      (/** @type {Error} */ e) =>
        e instanceof PlanError && /v0\.10\.0 is already released.*Bump the version/.test(e.message),
    );
  });

  it('refuses a version behind the latest release', () => {
    const behind = commit('0.9.5');
    assert.throws(() => push(behind), /behind the latest release v0\.10\.0/);
  });

  it('redeploys a tag you name, with no automatic rollback', () => {
    const p = plan({ event: 'workflow_dispatch', ref: 'v0.9.0', cwd: repo });
    assert.deepEqual(
      { deploy: p.deploy, mode: p.mode, sha: p.sha, tagged: p.tagged, previous: p.previous },
      { deploy: 'true', mode: 'redeploy', sha: shas.v090, tagged: 'true', previous: '' },
    );
  });

  it('refuses anything else', () => {
    const cases = [
      [{ event: 'workflow_dispatch', ref: 'main' }, /must be a release tag/],
      [{ event: 'workflow_dispatch', ref: 'v9.9.9' }, /there is no tag v9\.9\.9/],
      [{ event: 'workflow_dispatch', ref: 'v1.0.0; rm -rf /' }, /must be a release tag/],
      [{ event: 'pull_request', sha: shas.v010 }, /unexpected event/],
      [{ event: 'push', sha: 'HEAD' }, /full commit SHA/],
    ];
    for (const [input, message] of cases) {
      assert.throws(() => plan({ ...input, cwd: repo }), message, JSON.stringify(input));
    }
  });

  it('compares tags numerically', () => {
    assert.ok(compareTags('v0.10.0', 'v0.9.9') > 0);
    assert.ok(compareTags('v1.0.0', 'v1.0.1') < 0);
    assert.equal(compareTags('v2.3.4', 'v2.3.4'), 0);
  });

  it('as a script: writes $GITHUB_OUTPUT, and fails with an ::error:: line', () => {
    const output = join(repo, 'github-output.txt');
    writeFileSync(output, '');
    const ok = spawnSync(process.execPath, [SCRIPT], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        RELEASE_EVENT: 'push',
        RELEASE_SHA: shas.v0100,
        GITHUB_OUTPUT: output,
      },
    });
    assert.equal(ok.status, 0, ok.stderr);
    const lines = readFileSync(output, 'utf8').trim().split('\n');
    assert.ok(lines.includes('deploy=true'));
    assert.ok(lines.includes('previous=v0.9.0'));
    assert.ok(lines.every((l) => /^[a-z_]+=[^\n]*$/.test(l)));

    const bad = spawnSync(process.execPath, [SCRIPT], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, RELEASE_EVENT: 'workflow_dispatch', RELEASE_REF: 'main' },
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /^::error title=Release not deployed::ref must be a release tag/m);
  });
});

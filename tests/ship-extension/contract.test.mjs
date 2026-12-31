// @ts-check
// Cycle 4, R4 and R5: the ship contract for an extension, against the schema, the files it names and the skill.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { PLUGIN_ROOT } from '../../plugins/factory/scripts/lib/plugin.mjs';
import { validate } from '../../plugins/factory/scripts/lib/schema.mjs';
import { TEMPLATES_DIR } from '../../plugins/factory/scripts/lib/templates.mjs';
import { job, workflow } from './release-harness.mjs';

const read = (/** @type {string[]} */ ...path) => readFileSync(join(PLUGIN_ROOT, ...path), 'utf8');
const schema = JSON.parse(read('schemas', 'contract.schema.json'));
const contract = JSON.parse(read('ship', 'extension', 'contract.json'));
const skill = read('skills', 'ship-extension', 'SKILL.md');
const script = (/** @type {string[]} */ run) =>
  run[1].replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN_ROOT);

describe("the extension's ship contract", () => {
  it('matches the schema, as the others still do', () => {
    for (const platform of ['web', 'mobile', 'extension'])
      assert.deepEqual(
        validate(schema, JSON.parse(read('ship', platform, 'contract.json'))),
        [],
        platform,
      );
    assert.deepEqual([contract.platform, contract.preview.waitMinutes], ['extension', 10]);
  });

  it('takes a folder without an address, and still wants one for an address and a run', () => {
    const problems = (/** @type {any} */ result) => validate(schema.$defs.previewResult, result);
    const folder = { kind: 'folder', url: '', path: 'a', dist: 'b', sha: 'c', ready: true };
    assert.deepEqual(problems(folder), []);
    for (const key of ['path', 'dist', 'sha', 'ready']) {
      const less = Object.fromEntries(Object.entries(folder).filter(([name]) => name !== key));
      assert.notDeepEqual(problems(less), [], key);
    }
    for (const kind of ['url', 'run']) {
      const other = { kind, url: 'https://x.example', sha: 'c', ready: true };
      assert.deepEqual(problems(other), []);
      assert.notDeepEqual(problems({ ...other, url: '' }), []);
      assert.notDeepEqual(problems({ kind, sha: 'c', ready: true }), []);
    }
  });

  it('points at a preview script that prints a valid result', () => {
    for (const { run } of [contract.preview, contract.smoke]) {
      assert.ok(existsSync(script(run)), run[1]);
      assert.deepEqual(run.slice(2), ['--sha', '<sha>']);
    }
    // A repo with nothing to build: the shape is the same.
    const dir = mkdtempSync(join(tmpdir(), 'factory-contract-'));
    try {
      const git = (/** @type {string[]} */ ...args) => {
        const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
        return spawnSync('git', [...who, ...args], { cwd: dir, encoding: 'utf8' }).stdout.trim();
      };
      git('init', '-q');
      git('commit', '-q', '--allow-empty', '-m', 'x');
      const sha = git('rev-parse', 'HEAD');
      const out = spawnSync(process.execPath, [script(contract.preview.run), '--sha', sha], {
        ...{ cwd: dir, encoding: 'utf8' },
        env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
      });
      assert.equal(out.status, 1, out.stderr);
      const result = JSON.parse(out.stdout);
      assert.deepEqual(validate(schema.$defs.previewResult, result), []);
      assert.deepEqual([result.sha, result.ready], [sha, false]);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  it('names the job that releases, in production, and has no rollback', () => {
    const { workflow: file, job: name, environment, runner } = contract.release;
    assert.ok(existsSync(join(TEMPLATES_DIR, 'extension', file)));
    assert.deepEqual([name, runner], ['release-extension', 'github-actions']);
    assert.ok(job(name).includes(`\n    environment:\n      name: ${environment}\n`));
    assert.deepEqual(contract.rollback, { automatic: null, manual: null, who: 'you' });
    assert.doesNotMatch(workflow.replaceAll('factory:release-rollback', ''), /roll(ed)?[- ]?back/i);
  });

  it('is explained in the skill, with the words of the release notes', () => {
    assert.equal(contract.skill, 'ship-extension');
    for (const step of ['preview', 'release', 'smoke', 'rollback'])
      assert.match(skill, new RegExp(`^\\| \`${step}\``, 'm'));
    for (const said of [
      ...[/No browser updates by itself/, /\*\*The live site\.\*\*/, /\*\*Edge\*\*/],
      ...[/an earlier version's zip/, /Nothing was published and nobody's version changed/],
      ...[/Never re-run `release\.yml`/, /needs no secret/],
    ])
      assert.match(skill, said);
    for (const both of [
      'chrome://extensions',
      'edge://extensions',
      'Developer mode',
      'Load unpacked',
      'Reload on the extension',
    ])
      assert.ok(skill.includes(both) && workflow.includes(both), both);
    assert.doesNotMatch(skill, /staging|sentry|railway|testers/i);
    const pipeline = read('skills', '_shared', 'pipeline.md');
    assert.match(pipeline, /^\| `factory:ship-extension` +\| verify, operate +\| required/m);
    assert.match(pipeline, /start it in Chromium \(`factory:ship-extension` preview\)/);
  });
});

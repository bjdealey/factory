// @ts-check
// Cycle 3, R3: the ship contract for mobile, against the schema and the files it names, and what
// Operate's files tell a mobile product about releases.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validate } from '../../plugins/factory/scripts/lib/schema.mjs';
import {
  TEMPLATES_DIR,
  planRender,
  templateValues,
} from '../../plugins/factory/scripts/lib/templates.mjs';
import { job } from './release-harness.mjs';

const ROOT = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
const json = (/** @type {string[]} */ ...path) =>
  JSON.parse(readFileSync(join(ROOT, ...path), 'utf8'));
const schema = json('schemas', 'contract.schema.json');
const contract = json('ship', 'mobile', 'contract.json');
const skill = readFileSync(join(ROOT, 'skills', 'ship-mobile', 'SKILL.md'), 'utf8');

describe('the mobile ship contract', () => {
  it('matches the schema, which still refuses an agent that releases or rolls back', () => {
    assert.deepEqual(validate(schema, contract), []);
    const { release, rollback, preview, smoke } = contract;
    for (const bad of [
      { release: { ...release, runner: 'agent' } },
      { release: { ...release, environment: 'staging' } },
      { rollback: { ...rollback, who: 'claude' } },
      { rollback: { ...rollback, automatic: '' } },
      { rollback: { ...rollback, manual: [] } },
      { preview: { ...preview, waitMinutes: 101 } },
      { smoke: { ...smoke, runner: 'github-actions' } },
    ])
      assert.notDeepEqual(validate(schema, { ...contract, ...bad }), [], JSON.stringify(bad));
    const result = {
      kind: 'run',
      url: 'https://github.com/o/r/actions/runs/1',
      sha: 'a',
      ready: true,
    };
    assert.deepEqual(validate(schema.$defs.previewResult, result), []);
  });

  it('points at things that exist: the skill, the script and the release job', () => {
    assert.equal(contract.skill, 'ship-mobile');
    for (const { run } of [contract.preview, contract.smoke])
      assert.ok(existsSync(join(ROOT, run[1].replace('${CLAUDE_PLUGIN_ROOT}/', ''))), run[1]);
    assert.equal(contract.smoke.runner, 'preview');
    const { workflow, job: name, environment } = contract.release;
    assert.ok(existsSync(join(TEMPLATES_DIR, 'mobile', workflow)));
    assert.equal(name, 'release-mobile');
    assert.ok(job(name).includes(`\n    environment:\n      name: ${environment}\n`));
  });

  it('has no rollback, and neither has its workflow', () => {
    assert.deepEqual(contract.rollback, { automatic: null, manual: null, who: 'you' });
    const text = readFileSync(join(TEMPLATES_DIR, 'mobile', contract.release.workflow), 'utf8');
    assert.doesNotMatch(text.replaceAll('factory:release-rollback', ''), /roll(ed)?[- ]?back/i);
  });

  it('is explained in the skill', () => {
    for (const said of [
      /Merging\s+sends builds to testers/,
      /Apple can still hold or refuse a build/,
      /TestFlight, then the build, and choose Expire Build/,
      /Testing, Internal testing, and choose Pause track/,
      /never re-run `release\.yml`/,
      /never to a public one/,
    ])
      assert.match(skill, said);
    for (const step of ['preview', 'release', 'smoke', 'rollback'])
      assert.match(skill, new RegExp(`^\\| \`${step}\``, 'm'));
  });
});

describe("Operate's files in a mobile product", () => {
  const product = { name: 'demo', owner: 'acme', factoryRepo: 'acme/factory' };
  /** @param {Parameters<typeof templateValues>[0]} of */
  const texts = (of) =>
    ['.factory/operate/TRIAGE.md', '.claude/agents/triager.md', '.claude/agents/hotfixer.md'].map(
      (file) =>
        String(
          planRender([join(TEMPLATES_DIR, 'operate')], '/nowhere', templateValues(of)).get(file),
        ),
    );
  it('promise no rollback, deploy or smoke check', () => {
    const mobile = texts({ ...product, mobile: { id: 'com.acme.demo', stores: ['ios'] } });
    for (const text of mobile)
      assert.doesNotMatch(
        text,
        /smoke[- ](check|test)|rolls back|back on the previous|never deployed/,
      );
    assert.match(mobile[0], /Merging sends it to your testers/);
    assert.match(mobile[1], /what each store has/);
    const web = texts(product);
    assert.match(web[0], /rolls back automatically if the smoke check fails/);
    assert.match(web[0], /`release\.yml` smoke-tests it and opens a new issue/);
    assert.match(web[1], /marker: a release failed its smoke check or never deployed\)/);
    assert.match(web[1], /the body lists which smoke checks failed/);
    assert.match(web[1], /never deployed \(no smoke check ran\) is most often/);
    assert.match(web[1], /production is back on the previous/);
    assert.match(web[2], /`\/healthz` reporting the wrong SHA or a page not\n {3}loading\)/);
    assert.match(web[2], /\n {3}pnpm exec vitest run <test file>\n {3}```/);
  });
});

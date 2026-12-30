// @ts-check
// Cycle 3, R2.1: the mobile template's mobile-preview.yml, and plugin-ci's copy of it. GitHub can't
// start a workflow from a rendered folder, so plugin-ci runs the same steps on a rendered product;
// these tests keep the two the same. actionlint (plugin-ci's `templates` job) checks the syntax.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  renderText,
  templateValues,
  TEMPLATES_DIR,
} from '../../plugins/factory/scripts/lib/templates.mjs';

const source = readFileSync(
  join(TEMPLATES_DIR, 'mobile', '.github', 'workflows', 'mobile-preview.yml'),
  'utf8',
);
/** @param {string[]} stores */
const rendered = (stores) =>
  renderText(
    source,
    templateValues({
      name: 'ci-check',
      owner: 'o',
      factoryRepo: 'o/factory',
      mobile: { id: 'com.example.cicheck', stores },
    }),
  );
const workflow = rendered(['ios', 'android']);
const ci = readFileSync(new URL('../../.github/workflows/plugin-ci.yml', import.meta.url), 'utf8');

/**
 * The text of one job, from its `  name:` line to the next job.
 * @param {string} text
 * @param {string} name
 */
function job(text, name) {
  const start = text.indexOf(`\n  ${name}:\n`);
  assert.ok(start > 0, `job ${name}`);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  return (next < 0 ? rest : rest.slice(0, next + 1)).trimEnd();
}

/**
 * The lines of a block such as `env:`, without its indentation.
 * @param {string} text
 * @param {string} key
 */
function block(text, key) {
  const [, indent, body] = new RegExp(`^( *)${key}:\\n((?:\\1 +.*\\n)+)`, 'm').exec(text) ?? [];
  assert.ok(body, key);
  return body.split('\n').map((line) => line.slice(indent.length));
}

describe('mobile-preview.yml', () => {
  it('runs on every push to develop, may only read, and uses no secret', () => {
    assert.match(workflow, /\non:\n {2}push:\n {4}branches: \[develop\]\n\n/);
    assert.match(workflow, /\npermissions:\n {2}contents: read\n\n/);
    assert.doesNotMatch(workflow, /secrets\.|environment:|EXPO_TOKEN|\beas\b/);
    assert.doesNotMatch(workflow, /paths/);
  });

  it('has one job for each store, which runs only for a store the product chose', () => {
    assert.match(
      job(workflow, 'android'),
      /if: contains\(fromJSON\('\["ios","android"\]'\), 'android'\)/,
    );
    assert.match(job(workflow, 'ios'), /if: contains\(fromJSON\('\["ios","android"\]'\), 'ios'\)/);
    assert.match(
      job(rendered(['android']), 'ios'),
      /if: contains\(fromJSON\('\["android"\]'\), 'ios'\)/,
    );
  });

  it('builds the commit it runs for into a release build, and uploads nothing to Sentry', () => {
    assert.match(workflow, /EXPO_PUBLIC_FACTORY_SHA: \$\{\{ github\.sha \}\}/);
    assert.match(workflow, /SENTRY_DISABLE_AUTO_UPLOAD: 'true'/);
    assert.match(job(workflow, 'android'), /assembleRelease/);
    assert.match(job(workflow, 'ios'), /-configuration Release/);
  });

  it('checks what it downloads, and lets no step fail quietly', () => {
    assert.match(workflow, /MAESTRO_SHA256: [0-9a-f]{64}\n/);
    for (const name of ['android', 'ios']) assert.match(job(workflow, name), /shasum -a 256 -c -/);
    assert.doesNotMatch(workflow, /continue-on-error|\|\| true/);
  });
});

describe("plugin-ci's copy", () => {
  for (const name of ['android', 'ios']) {
    it(`runs the ${name} job's own steps, machine and environment`, () => {
      const real = job(workflow, name);
      const copy = job(ci, `mobile-preview-${name}`);
      const from = '      - uses: pnpm/action-setup';
      assert.ok(real.includes(from) && copy.includes(from));
      assert.equal(copy.slice(copy.indexOf(from)), real.slice(real.indexOf(from)));
      for (const line of [/runs-on: .*/, /timeout-minutes: .*/])
        assert.equal(line.exec(copy)?.[0], line.exec(real)?.[0]);
      assert.deepEqual(block(copy, 'env'), block(workflow, 'env'));
      assert.deepEqual(block(copy, 'defaults'), block(workflow, 'defaults'));
      // Before those steps, the real job only checks the code out.
      assert.match(real, /steps:\n {6}- uses: actions\/checkout@v7\n {6}- uses: pnpm/);
    });
  }
});

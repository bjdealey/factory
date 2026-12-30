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

  it('has a build and a run job for each store, only for a store the product chose', () => {
    for (const store of ['android', 'ios']) {
      assert.ok(
        job(workflow, `build-${store}`).includes(
          `if: contains(fromJSON('["ios","android"]'), '${store}')`,
        ),
      );
      assert.match(job(workflow, store), new RegExp(`\\n    needs: build-${store}\\n`));
      assert.doesNotMatch(job(workflow, store), /\n {4}if:/);
    }
    const one = job(rendered(['android']), 'build-ios');
    assert.ok(one.includes(`if: contains(fromJSON('["android"]'), 'ios')`));
  });

  it('builds the commit it runs for into a release build, and uploads nothing to Sentry', () => {
    assert.match(workflow, /EXPO_PUBLIC_FACTORY_SHA: \$\{\{ github\.sha \}\}/);
    assert.match(workflow, /SENTRY_DISABLE_AUTO_UPLOAD: 'true'/);
    assert.match(job(workflow, 'build-android'), /assembleRelease/);
    assert.match(job(workflow, 'build-ios'), /-configuration Release/);
  });

  it("never runs the product's own code on the machine that judges it", () => {
    for (const store of ['android', 'ios']) {
      const run = job(workflow, store);
      assert.doesNotMatch(run, /pnpm|npm |npx|expo|gradlew|xcodebuild|pod |cache:/);
      assert.match(run, /node scripts\/preview-report\.mjs/);
      assert.doesNotMatch(job(workflow, `build-${store}`), /preview-report|maestro/i);
    }
    // The one action that isn't GitHub's, in the job that makes the evidence, is pinned to a commit.
    assert.match(workflow, /uses: reactivecircus\/android-emulator-runner@[0-9a-f]{40} # v/);
  });

  it('checks what it downloads, and lets no step fail quietly', () => {
    assert.match(workflow, /MAESTRO_SHA256: [0-9a-f]{64}\n/);
    for (const name of ['android', 'ios']) assert.match(job(workflow, name), /shasum -a 256 -c -/);
    assert.doesNotMatch(workflow, /continue-on-error|\|\| true/);
  });
});

describe("plugin-ci's copy", () => {
  for (const name of ['build-android', 'android', 'build-ios', 'ios']) {
    it(`runs the ${name} job's own steps, machine and environment`, () => {
      const real = job(workflow, name);
      const copy = job(ci, `mobile-${name}`);
      const [, steps] = real.split('    steps:\n      - uses: actions/checkout@v7\n');
      const [, copied] = copy.split("      # The rest is mobile-preview.yml's own job.\n");
      assert.ok(steps && copied);
      assert.equal(copied, steps);
      for (const line of [/runs-on: .*/, /timeout-minutes: .*/])
        assert.equal(line.exec(copy)?.[0], line.exec(real)?.[0]);
      assert.deepEqual(block(copy, 'env'), block(workflow, 'env'));
      assert.deepEqual(block(copy, 'defaults'), block(workflow, 'defaults'));
    });
  }
});

// @ts-check
// T28–T29: the shape of the web template's release.yml and .railway/railway.ts. actionlint (in the
// plugin-ci `templates` job) checks the workflow's syntax and expressions; this checks that it
// does what SPEC-ship-web says, in the right order, with secrets only where they belong.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  renderText,
  TEMPLATES_DIR,
  templateValues,
} from '../../plugins/factory/scripts/lib/templates.mjs';

const WEB = join(TEMPLATES_DIR, 'web');
const workflow = readFileSync(join(WEB, '.github', 'workflows', 'release.yml'), 'utf8');

/**
 * The text of one job, from its `  name:` line to the next job.
 * @param {string} name
 */
function job(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start > 0, `job ${name}`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/**
 * A step's block within a job, from its `- name:` line to the next step.
 * @param {string} jobText
 * @param {string} name
 */
function step(jobText, name) {
  const start = jobText.indexOf(`- name: ${name}\n`);
  assert.ok(start > 0, `step "${name}"`);
  const rest = jobText.slice(start);
  const next = rest.slice(1).search(/\n {6}- (?:name|uses|run):/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

describe('release.yml', () => {
  const release = job('release-web');

  it('runs on pushes to main, except planning-only ones, and on a tag you name', () => {
    assert.match(workflow, /\n {2}push:\n {4}branches: \[main\]\n/);
    const ignored = /paths-ignore: \[([^\]]*)\]/.exec(workflow)?.[1] ?? '';
    for (const path of ['spec/**', 'docs/**', 'tasks/**', 'CONSTRAINTS.md']) {
      assert.ok(ignored.includes(`'${path}'`), path);
    }
    assert.match(workflow, /\n {2}workflow_dispatch:\n {4}inputs:\n {6}ref:\n/);
    assert.match(workflow, /concurrency:\n {2}group: release\n {2}cancel-in-progress: false\n/);
    assert.match(workflow, /\npermissions: \{\}\n/);
  });

  it('decides in a plan job that holds no secrets, and deploys only when it says so', () => {
    const plan = job('plan');
    assert.doesNotMatch(plan, /secrets\.|environment:/);
    assert.match(plan, /run: node scripts\/release-plan\.mjs/);
    assert.match(release, /needs: plan\n {4}if: needs\.plan\.outputs\.deploy == 'true'\n/);
  });

  it('runs release-web in the production environment, which alone holds the secrets', () => {
    assert.match(release, /environment:\n {6}name: production\n/);
    assert.equal(workflow.split('secrets.').length - 1, 2);
    assert.match(release, /RAILWAY_TOKEN: \$\{\{ secrets\.RAILWAY_TOKEN \}\}/);
    assert.match(release, /SENTRY_AUTH_TOKEN: \$\{\{ secrets\.SENTRY_AUTH_TOKEN \}\}/);
    assert.doesNotMatch(workflow, /RAILWAY_API_TOKEN/);
  });

  it('puts no Railway address in public text: no environment URL, none in the issues (CP7)', () => {
    assert.doesNotMatch(workflow, /url: \$\{\{ vars\.PRODUCTION_URL \}\}/);
    for (const name of [
      'Open an issue about the failed release',
      'Open an issue about the failed deploy',
    ]) {
      const text = step(release, name);
      assert.doesNotMatch(text, /echo .*\$PRODUCTION_URL/, name);
      const sed = text.indexOf("up\\.railway\\.app#the production URL#g' issue.md");
      assert.ok(sed > 0 && sed < text.indexOf('gh issue create'), name);
    }
  });

  it('never puts untrusted input straight into a shell', () => {
    for (const line of workflow.split('\n')) {
      if (/\$\{\{\s*(?:inputs|github\.event)\./.test(line)) {
        assert.match(line, /^\s+[A-Z_]+: \$\{\{/, `only via env: ${line.trim()}`);
      }
    }
  });

  it('deploys, smokes, then tags and records the release, in that order', () => {
    const order = [
      'Check production is set up',
      'Write build-info.json',
      'Build',
      'Create the Sentry release and upload source maps',
      'Deploy to production',
      'Smoke test production',
      'Publish the GitHub Release',
      'Record the deploy in Sentry',
      'Check out the previous release',
      'Roll back to the previous release',
      'Open an issue about the failed release',
      'Open an issue about the failed deploy',
      'Fail the release',
    ];
    const at = order.map((name) => release.indexOf(`- name: ${name}\n`));
    assert.ok(
      at.every((i) => i > 0),
      `missing: ${order.filter((_, i) => at[i] < 0)}`,
    );
    assert.deepEqual(
      [...at].sort((a, b) => a - b),
      at,
    );

    assert.match(
      step(release, 'Deploy to production'),
      /run: railway up --service app --environment production --ci\n/,
    );
    const smoke = step(release, 'Smoke test production');
    assert.match(smoke, /id: smoke\n/);
    assert.match(smoke, /continue-on-error: true\n/);
    assert.match(smoke, /node scripts\/smoke-web\.mjs "\$PRODUCTION_URL" "\$SHA"/);
    assert.match(
      step(release, 'Publish the GitHub Release'),
      /if: steps\.smoke\.outcome == 'success' && needs\.plan\.outputs\.mode == 'release'/,
    );
    assert.match(
      step(release, 'Publish the GitHub Release'),
      /gh release create "\$TAG" --target "\$SHA"/,
    );
    assert.match(
      step(release, 'Record the deploy in Sentry'),
      /sentry-cli release deploy "\$SHA" production/,
    );
  });

  it('rolls back automatically and opens an issue when the smoke check fails', () => {
    const rollback = step(release, 'Roll back to the previous release');
    assert.match(
      rollback,
      /if: steps\.smoke\.outcome == 'failure' && needs\.plan\.outputs\.previous != ''/,
    );
    assert.match(rollback, /working-directory: rollback\n/);
    assert.match(rollback, /railway up --service app --environment production --ci/);
    assert.match(rollback, /smoke-web\.mjs "\$PRODUCTION_URL" "\$PREVIOUS_SHA"/);
    assert.match(
      step(release, 'Check out the previous release'),
      /ref: \$\{\{ needs\.plan\.outputs\.previous \}\}/,
    );

    const issue = step(release, 'Open an issue about the failed release');
    assert.match(issue, /if: steps\.smoke\.outcome == 'failure'\n/);
    assert.match(issue, /title="Rolled back \$TAG → \$PREVIOUS"/);
    assert.match(issue, /<!-- factory:release-rollback \$TAG -->/);
    assert.match(issue, /gh issue create --title "\$title" --body-file issue\.md --label bug/);
    assert.match(step(release, 'Fail the release'), /exit 1/);
  });

  it('gives each job a timeout', () => {
    assert.match(job('plan'), /timeout-minutes: \d+/);
    assert.match(release, /timeout-minutes: \d+/);
  });
});

describe('.railway/railway.ts', () => {
  const values = templateValues({
    name: 'screen-compiler',
    owner: 'someone',
    factoryRepo: 'someone/factory',
  });
  const text = renderText(
    readFileSync(join(WEB, '.railway', 'railway.ts'), 'utf8'),
    values,
    'railway.ts',
  );

  /**
   * Runs the rendered file with stand-ins for railway/iac, as `railway config plan` would for one
   * environment, and returns the project it declares.
   * @param {string} environment
   */
  async function declared(environment) {
    const stubs = [
      'const defineRailway = (fn) => fn;',
      'const github = (repo, options) => ({ github: repo, ...options });',
      'const service = (name, settings) => ({ name, ...settings });',
      'const project = (name, settings) => ({ name, ...settings });',
    ].join('\n');
    const code = text.replace(/^import .* from 'railway\/iac';$/m, stubs);
    assert.notEqual(code, text, 'imports railway/iac');
    const mod = await import(`data:text/javascript,${encodeURIComponent(code)}`);
    return mod.default({
      environment,
      isEnvironment: (/** @type {string} */ e) => e === environment,
    });
  }

  it('builds and starts the app, gates traffic on /healthz and migrates before deploying', async () => {
    for (const environment of ['staging', 'production']) {
      const { name, resources } = await declared(environment);
      assert.equal(name, 'screen-compiler');
      assert.equal(resources.length, 1);
      const [app] = resources;
      assert.equal(app.name, 'app');
      assert.equal(app.build, 'pnpm build');
      assert.equal(app.start, 'node apps/api/src/index.ts');
      assert.equal(app.healthcheck, '/healthz');
      assert.ok(app.healthcheckTimeout <= 300);
      assert.equal(app.preDeploy, 'pnpm db:migrate');
    }
  });

  it('deploys staging from develop, and gives production no source: only release.yml deploys it', async () => {
    const staging = (await declared('staging')).resources[0];
    assert.deepEqual(staging.source, {
      github: 'someone/screen-compiler',
      branch: 'develop',
      checkSuites: true,
    });
    const production = (await declared('production')).resources[0];
    assert.equal(production.source, undefined);
  });

  it('never reads or writes variables', async () => {
    for (const environment of ['staging', 'production']) {
      const declaredProject = await declared(environment);
      assert.deepEqual(declaredProject.variables, { managed: false });
      assert.equal(declaredProject.resources[0].env, undefined);
    }
  });

  it('replaces railway.json, which Railway no longer reads for railway up', () => {
    assert.ok(!existsSync(join(WEB, 'railway.json')));
  });
});

// @ts-check
// release.yml's first job: decide what this run deploys, before anything touches production.
//
//   push to main (Gate 2):  RELEASE_EVENT=push RELEASE_SHA=<commit>
//   your redeploy/rollback: RELEASE_EVENT=workflow_dispatch RELEASE_REF=v1.2.3
//
// A push deploys package.json's version as tag v<version>. It deploys nothing at 0.0.0 (the
// repo's first commits), and refuses a version that's already released from another commit or
// is behind the latest release: Verify's chore/release PR (or a hotfix) must bump it first.
// `previous` is the release to roll back to if the smoke check fails.
//
// Prints the plan as JSON and, in Actions, appends it to $GITHUB_OUTPUT as key=value lines.
// Exits 1 with an ::error:: line when the run must not deploy.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/**
 * @typedef {object} Plan
 * @property {'true' | 'false'} deploy
 * @property {'release' | 'redeploy' | 'none'} mode
 * @property {string} sha
 * @property {string} version
 * @property {string} tag
 * @property {'true' | 'false'} tagged  whether the tag already exists (a re-run)
 * @property {string} previous  the release to roll back to, or ''
 * @property {string} previous_sha
 * @property {string} previous_version
 * @property {string} reason
 */

export class PlanError extends Error {}

/** @param {string} cwd */
function gitIn(cwd) {
  /** @param {string[]} args */
  const git = (args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  /** @param {string} tag */
  const commitOf = (tag) => {
    try {
      return git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
    } catch {
      return '';
    }
  };
  return { git, commitOf };
}

/**
 * @param {string} a
 * @param {string} b
 */
export function compareTags(a, b) {
  const x = TAG.exec(a);
  const y = TAG.exec(b);
  if (!x || !y) throw new PlanError(`not a release tag: ${x ? b : a}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d) return d;
  }
  return 0;
}

/**
 * @param {Partial<Plan>} fields
 * @returns {Plan}
 */
const planOf = (fields) => ({
  deploy: 'false',
  mode: 'none',
  sha: '',
  version: '',
  tag: '',
  tagged: 'false',
  previous: '',
  previous_sha: '',
  previous_version: '',
  reason: '',
  ...fields,
});

/**
 * @param {object} input
 * @param {string} [input.event]
 * @param {string} [input.sha]
 * @param {string} [input.ref]
 * @param {string} [input.cwd]
 * @returns {Plan}
 */
export function plan({ event, sha = '', ref = '', cwd = process.cwd() }) {
  const { git, commitOf } = gitIn(cwd);

  if (event === 'workflow_dispatch') {
    if (!TAG.test(ref)) throw new PlanError(`ref must be a release tag like v1.2.3, not "${ref}"`);
    const target = commitOf(ref);
    if (!target) throw new PlanError(`there is no tag ${ref}`);
    return planOf({
      deploy: 'true',
      mode: 'redeploy',
      sha: target,
      version: ref.slice(1),
      tag: ref,
      tagged: 'true',
      reason: `redeploying ${ref} (${target.slice(0, 7)}) as you asked`,
    });
  }
  if (event !== 'push') throw new PlanError(`unexpected event "${event}"`);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new PlanError(`RELEASE_SHA must be a full commit SHA`);

  /** @type {Record<string, unknown>} */
  const pkg = JSON.parse(git(['show', `${sha}:package.json`]));
  const version = typeof pkg.version === 'string' ? pkg.version : '';
  const tag = `v${version}`;
  if (!TAG.test(tag)) throw new PlanError(`package.json version "${version}" isn't x.y.z`);
  if (version === '0.0.0') {
    return planOf({
      sha,
      version,
      reason: 'package.json is at 0.0.0, so nothing is released yet. Verify bumps it.',
    });
  }

  const existing = commitOf(tag);
  if (existing && existing !== sha) {
    throw new PlanError(
      `${tag} is already released from ${existing.slice(0, 7)}. Bump the version in package.json (Verify's chore/release PR, or the hotfix PR, does this), then merge again.`,
    );
  }
  const releases = git(['tag', '--list', 'v*'])
    .split('\n')
    .filter((t) => TAG.test(t) && t !== tag)
    .sort((a, b) => compareTags(b, a));
  const latest = releases[0];
  if (latest && compareTags(latest, tag) > 0) {
    throw new PlanError(`package.json is at ${version}, behind the latest release ${latest}`);
  }
  const previous = latest ?? '';
  return planOf({
    deploy: 'true',
    mode: 'release',
    sha,
    version,
    tag,
    tagged: existing ? 'true' : 'false',
    previous,
    previous_sha: previous ? commitOf(previous) : '',
    previous_version: previous.slice(1),
    reason: existing
      ? `re-running ${tag}: deploying it again`
      : `releasing ${tag}${previous ? `; rollback target ${previous}` : ' (the first release)'}`,
  });
}

/** @param {NodeJS.ProcessEnv} env */
export function main(env = process.env) {
  try {
    const result = plan({ event: env.RELEASE_EVENT, sha: env.RELEASE_SHA, ref: env.RELEASE_REF });
    console.log(JSON.stringify(result, null, 2));
    if (env.GITHUB_OUTPUT) {
      const lines = Object.entries(result).map(([k, v]) => `${k}=${v.replace(/[\r\n]+/g, ' ')}`);
      appendFileSync(env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
    }
    console.error(`release-plan: ${result.reason}`);
    return 0;
  } catch (error) {
    if (!(error instanceof PlanError)) throw error;
    console.log(`::error title=Release not deployed::${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}

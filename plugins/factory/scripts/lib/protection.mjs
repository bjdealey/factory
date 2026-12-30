// @ts-check
// The protection a product repo needs (SPEC-bootstrap): what it is, how to apply it, and how to
// check it. Used by scripts/protect-repo.mjs, which only the owner runs. Every call goes through
// an `api` function, so tests can run against a simulated GitHub.

import { NotReadableHereError } from './gh.mjs';

/**
 * A GitHub REST call. Returns the parsed JSON (null for an empty body), or null for a GET that
 * finds nothing (404). Throws on any other failure.
 * @typedef {(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', endpoint: string, body?: unknown) => any} Api
 */
/**
 * `unread`: a cloud session can't read it, so it's neither right nor wrong here.
 * @typedef {{ id: string, ok: boolean, unread?: boolean, note?: string }} Check
 */

/** What the note of an `unread` check says. build-plan.mjs passes on the lines that have it. */
export const UNREAD = "couldn't be read from a cloud session";

/** The rulesets, as GitHub's API takes them. The bypass list is empty, so they bind the owner too. */
export const RULESETS = [
  {
    name: 'factory-main',
    target: 'branch',
    enforcement: 'active',
    bypass_actors: [],
    conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } },
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      {
        type: 'pull_request',
        parameters: {
          // 0, because GitHub doesn't let you approve your own PR. Merging is Gate 2.
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: false,
        },
      },
      {
        type: 'required_status_checks',
        parameters: {
          strict_required_status_checks_policy: false,
          required_status_checks: [{ context: 'ci' }],
        },
      },
    ],
  },
  {
    name: 'factory-develop',
    target: 'branch',
    enforcement: 'active',
    bypass_actors: [],
    conditions: { ref_name: { include: ['refs/heads/develop'], exclude: [] } },
    rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }],
  },
];

/**
 * Whether `have` contains everything in `want` (objects by key, arrays by position).
 * @param {unknown} have
 * @param {unknown} want
 * @returns {boolean}
 */
function covers(have, want) {
  if (Array.isArray(want)) {
    return (
      Array.isArray(have) && have.length === want.length && want.every((w, k) => covers(have[k], w))
    );
  }
  if (want && typeof want === 'object') {
    if (!have || typeof have !== 'object') return false;
    const h = /** @type {Record<string, unknown>} */ (have);
    return Object.entries(want).every(([key, w]) => covers(h[key], w));
  }
  return have === want;
}

/**
 * Problems with a ruleset as GitHub returns it, compared with what it should be.
 * @param {any} have
 * @param {(typeof RULESETS)[number]} want
 * @returns {string[]}
 */
export function rulesetProblems(have, want) {
  /** @type {string[]} */
  const problems = [];
  if (have.enforcement !== 'active') problems.push(`enforcement is ${have.enforcement}`);
  if (have.target !== 'branch') problems.push(`applies to ${have.target}, not branches`);
  // GitHub may leave the list out for someone who can't edit the ruleset.
  if (!Array.isArray(have.bypass_actors)) problems.push("its bypass list can't be read");
  else if (have.bypass_actors.length) problems.push('has a bypass list');
  if (!covers(have.conditions?.ref_name?.include, want.conditions.ref_name.include)) {
    problems.push('targets the wrong branch');
  }
  const excluded = have.conditions?.ref_name?.exclude;
  if (!Array.isArray(excluded) || excluded.length) problems.push('leaves some branches out');
  for (const rule of want.rules) {
    const found = (have.rules ?? []).find((/** @type {any} */ r) => r.type === rule.type);
    if (!found) problems.push(`no ${rule.type} rule`);
    else if ('parameters' in rule && !covers(found.parameters, rule.parameters)) {
      problems.push(`${rule.type} rule differs`);
    }
  }
  return problems;
}

/**
 * Creates or corrects each ruleset. Returns what it did, one line each.
 * @param {Api} api
 * @param {string} repo
 */
function applyRulesets(api, repo) {
  const list = api('GET', `repos/${repo}/rulesets?includes_parents=false&per_page=100`) ?? [];
  return RULESETS.map((want) => {
    const summary = list.find((/** @type {any} */ r) => r.name === want.name);
    if (!summary) {
      api('POST', `repos/${repo}/rulesets`, want);
      return `created ruleset ${want.name}`;
    }
    const have = api('GET', `repos/${repo}/rulesets/${summary.id}`);
    const problems = have ? rulesetProblems(have, want) : ['unreadable'];
    if (!problems.length) return `ruleset ${want.name} already correct`;
    api('PUT', `repos/${repo}/rulesets/${summary.id}`, want);
    return `fixed ruleset ${want.name} (${problems.join(', ')})`;
  });
}

/**
 * The `production` environment, deployable only from main. Reviewers already set are kept;
 * with `requireApproval`, the owner is added as one.
 * @param {Api} api
 * @param {string} repo
 * @param {{ requireApproval?: boolean }} options
 */
function applyEnvironment(api, repo, { requireApproval = false }) {
  const done = [];
  const existing = api('GET', `repos/${repo}/environments/production`);
  const rule = (existing?.protection_rules ?? []).find(
    (/** @type {any} */ r) => r.type === 'required_reviewers',
  );
  /** @type {{ type: string, id: number }[]} */
  const reviewers = (rule?.reviewers ?? []).map((/** @type {any} */ r) => ({
    type: r.type,
    id: r.reviewer?.id,
  }));
  if (requireApproval) {
    const me = api('GET', 'user');
    if (!reviewers.some((r) => r.type === 'User' && r.id === me.id))
      reviewers.push({ type: 'User', id: me.id });
  }
  api('PUT', `repos/${repo}/environments/production`, {
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    ...(reviewers.length ? { reviewers } : {}),
  });
  done.push(existing ? 'updated environment production' : 'created environment production');

  const policies = api('GET', `repos/${repo}/environments/production/deployment-branch-policies`);
  const list = policies?.branch_policies ?? [];
  if (
    !list.some((/** @type {any} */ p) => p.name === 'main' && (p.type ?? 'branch') === 'branch')
  ) {
    api('POST', `repos/${repo}/environments/production/deployment-branch-policies`, {
      name: 'main',
      type: 'branch',
    });
    done.push('production: deploys allowed from main');
  }
  for (const p of list) {
    if (p.name === 'main' && (p.type ?? 'branch') === 'branch') continue;
    api('DELETE', `repos/${repo}/environments/production/deployment-branch-policies/${p.id}`);
    done.push(`production: removed deploys from ${p.type ?? 'branch'} ${p.name}`);
  }
  return done;
}

/**
 * @param {any} repoData
 */
const scanningOn = (repoData) =>
  repoData?.security_and_analysis?.secret_scanning?.status === 'enabled' &&
  repoData?.security_and_analysis?.secret_scanning_push_protection?.status === 'enabled';

/**
 * Applies all protection. Returns what it did, one line each.
 * @param {Api} api
 * @param {string} repo
 * @param {{ requireApproval?: boolean }} [options]
 */
export function protect(api, repo, options = {}) {
  const done = [...applyRulesets(api, repo), ...applyEnvironment(api, repo, options)];
  if (!scanningOn(api('GET', `repos/${repo}`))) {
    api('PATCH', `repos/${repo}`, {
      security_and_analysis: {
        secret_scanning: { status: 'enabled' },
        secret_scanning_push_protection: { status: 'enabled' },
      },
    });
    done.push('turned on secret scanning and push protection');
  }
  return done;
}

/**
 * Reads everything back. Read-only. A cloud session can't read the environment's settings, which
 * is a warning. It can read the rulesets, so any failure there throws.
 * @param {Api} api
 * @param {string} repo
 * @returns {Check[]}
 */
export function verify(api, repo) {
  /** @type {Check[]} */
  const checks = [];
  const list = api('GET', `repos/${repo}/rulesets?includes_parents=false&per_page=100`) ?? [];
  for (const want of RULESETS) {
    const summary = list.find((/** @type {any} */ r) => r.name === want.name);
    const have = summary ? api('GET', `repos/${repo}/rulesets/${summary.id}`) : null;
    const problems = have ? rulesetProblems(have, want) : ['missing'];
    checks.push({ id: `ruleset ${want.name}`, ok: !problems.length, note: problems.join(', ') });
  }
  checks.push(environmentCheck(api, repo));
  const data = api('GET', `repos/${repo}`);
  checks.push({
    id: 'secret scanning and push protection',
    ok: scanningOn(data),
    note: scanningOn(data) ? '' : 'off',
  });
  return checks;
}

/** @param {Api} api @param {string} repo @returns {Check} */
function environmentCheck(api, repo) {
  const id = 'environment production (main only)';
  let env;
  let policies;
  try {
    env = api('GET', `repos/${repo}/environments/production`);
    // Any branch may deploy: wrong, whatever the policies say.
    policies = env?.deployment_branch_policy?.custom_branch_policies
      ? api('GET', `repos/${repo}/environments/production/deployment-branch-policies`)
      : null;
  } catch (err) {
    if (err instanceof NotReadableHereError) return { id, ok: true, unread: true, note: UNREAD };
    throw err;
  }
  const names = (policies?.branch_policies ?? []).map(
    (/** @type {any} */ p) => `${p.type ?? 'branch'}:${p.name}`,
  );
  const onlyMain =
    env?.deployment_branch_policy?.custom_branch_policies === true &&
    names.length === 1 &&
    names[0] === 'branch:main';
  const allowed = `deploys allowed from: ${names.join(', ') || 'any branch'}`;
  return { id, ok: onlyMain, note: !env ? 'missing' : onlyMain ? '' : allowed };
}

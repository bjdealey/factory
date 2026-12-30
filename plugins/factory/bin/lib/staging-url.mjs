// @ts-check
// Where a product's staging is (spec R3.4), and whether a cloud session's network lets it through.
// The address is the owner's: it may be shown in the session, but never goes to GitHub.
import { request } from 'node:http';
import { NotReadableHereError, ghJson, ghRun } from './gh.mjs';

/** No address was found where this session can look. */
export class NoStagingUrlError extends Error {}

/**
 * The staging address: $STAGING_URL, else the repo's STAGING_URL variable. A cloud session can't
 * read the variable, so there it's the address of the newest staging deployment that succeeded.
 * @param {string | undefined} repo
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function stagingUrl(repo, env) {
  if (env.STAGING_URL) return env.STAGING_URL;
  try {
    const args = ['variable', 'get', 'STAGING_URL', ...(repo ? ['--repo', repo] : [])];
    return ghRun(args, { env }).trim();
  } catch (err) {
    if (err instanceof NotReadableHereError) return deployedUrl(repo, env);
    if (err instanceof Error && /not found|404/i.test(err.message)) {
      throw new NoStagingUrlError(
        `${repo ?? 'this repo'} has no STAGING_URL variable yet: run /factory:setup for the ship-web steps`,
      );
    }
    throw err;
  }
}

/** @param {string | undefined} repo @param {NodeJS.ProcessEnv} env */
function deployedUrl(repo, env) {
  const name = repo ?? ghJson(['repo', 'view', '--json', 'nameWithOwner'], { env }).nameWithOwner;
  const read = (/** @type {string} */ path) => ghJson(['api', `repos/${name}/${path}`], { env });
  /** @type {{ id: number, environment: string }[]} */
  const deployments = read('deployments?environment=staging&per_page=30');
  const newestFirst = deployments
    .filter((d) => d.environment === 'staging')
    .sort((a, b) => b.id - a.id);
  for (const { id } of newestFirst) {
    /** @type {{ state: string, environment_url?: string }[]} */
    const statuses = read(`deployments/${id}/statuses?per_page=100`);
    for (const { state, environment_url: address } of statuses) {
      const origin = state === 'success' ? railwayOrigin(address) : '';
      if (origin) return origin;
    }
  }
  throw new NoStagingUrlError('no staging address: STAGING_URL is not set in this session');
}

/** An app's own address on Railway, or ''. A link to its dashboard isn't one. @param {unknown} text */
function railwayOrigin(text) {
  if (typeof text !== 'string' || !URL.canParse(text)) return '';
  const { protocol, hostname, port, username, password, origin } = new URL(text);
  const plain = protocol === 'https:' && !port && !username && !password;
  return plain && /^[a-z0-9-]+\.up\.railway\.app$/.test(hostname) ? origin : '';
}

/**
 * Whether the proxy that a cloud session's traffic goes through refuses this address. Only its
 * own "no" counts: any other trouble may be staging's.
 * @param {string} address @param {NodeJS.ProcessEnv} env
 * @returns {Promise<boolean>}
 */
export async function networkBlocks(address, env) {
  const proxy = env.HTTPS_PROXY || env.https_proxy || '';
  const { protocol, hostname, port } = new URL(address);
  if (protocol !== 'https:' || !URL.canParse(proxy) || !proxy.startsWith('http://')) return false;
  const direct = (env.NO_PROXY || env.no_proxy || '').split(/[\s,]+/).filter(Boolean);
  const skips = (/** @type {string} */ entry) => {
    // As Node's fetch reads it: a bare name is that host alone.
    const [, star, name, only] = /^(\*?)(.*?)(?::(\d+))?$/.exec(entry.toLowerCase()) ?? [];
    if (only && only !== (port || '443')) return false;
    return star || name?.startsWith('.') ? hostname.endsWith(name ?? '') : hostname === name;
  };
  if (direct.some(skips)) return false;
  const via = new URL(proxy);
  const path = `${hostname}:${port || 443}`;
  let login = `${via.username}:${via.password}`;
  try {
    login = decodeURIComponent(login);
  } catch {
    // Not escaped: it's the login as it is.
  }
  const headers = {
    host: path,
    ...(via.username
      ? { 'proxy-authorization': `Basic ${Buffer.from(login).toString('base64')}` }
      : {}),
  };
  return new Promise((resolve) => {
    const ask = request({
      ...{ host: via.hostname, port: via.port || 80, method: 'CONNECT', path, headers },
    });
    const late = setTimeout(() => ask.destroy(), 10_000);
    ask.on('connect', (answer, socket) => {
      socket.destroy();
      resolve(answer.statusCode === 403);
    });
    ask.on('response', (answer) => {
      answer.destroy();
      resolve(answer.statusCode === 403);
    });
    ask.on('error', () => resolve(false));
    ask.on('close', () => {
      clearTimeout(late);
      resolve(false);
    });
    ask.end();
  });
}

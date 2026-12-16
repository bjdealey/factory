// Which release this build is, for the Sentry release and environment and for /healthz.
//
// - Staging deploys straight from `develop` through Railway's GitHub trigger, so Railway sets
//   RAILWAY_GIT_COMMIT_SHA (at build and run time); that wins, and a stray build-info.json is
//   ignored.
// - Production is deployed by release.yml with `railway up`, which has no commit variable.
//   release.yml writes build-info.json (sha, version, environment) before it builds, and
//   `railway up` uploads it, so Railway's build is byte-for-byte the bundle CI built and
//   uploaded source maps for.
// - Anywhere else (your machine, CI tests) it's "dev" in "development".
import { readFileSync } from 'node:fs';

export interface Release {
  sha: string;
  version: string;
  environment: string;
}

const BUILD_INFO = new URL('../build-info.json', import.meta.url);
const PACKAGE = new URL('../package.json', import.meta.url);

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

export function release(
  env: NodeJS.ProcessEnv = process.env,
  buildInfo: URL = BUILD_INFO,
): Release {
  const pkg = JSON.parse(readFileSync(PACKAGE, 'utf8')) as { version?: string };
  const version = pkg.version ?? '0.0.0';
  const railwaySha = text(env.RAILWAY_GIT_COMMIT_SHA);
  if (railwaySha) {
    return {
      sha: railwaySha,
      version,
      environment: text(env.RAILWAY_ENVIRONMENT_NAME) ?? 'development',
    };
  }
  let info: Record<string, unknown> = {};
  try {
    info = JSON.parse(readFileSync(buildInfo, 'utf8')) as Record<string, unknown>;
  } catch {
    // No build-info.json: not a release.yml build.
  }
  return {
    sha: text(info.sha) ?? 'dev',
    version: text(info.version) ?? version,
    environment: text(info.environment) ?? 'development',
  };
}

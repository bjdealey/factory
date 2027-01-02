#!/usr/bin/env node
// @ts-check
// Gets the screenshots that an app's preview run kept (mobile-preview.yml), for Verify's check of its drawn screens. An
// app can't be opened here, so these are all there is to compare. What can't be had is a problem, never no pictures.
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ghStatus } from './lib/gh.mjs';
import { resolveFactoryDir } from './lib/paths.mjs';

const USAGE = `usage: node app-pictures.mjs --repo <owner/name> --run <number> --platform <android|ios> [--platform …]
  Downloads each platform's screenshots to a folder that git ignores.
  Prints JSON: {ok, pictures: [{platform, file}], problems}.
exit codes: 0 every platform has pictures, 1 one has none, and problems says why, 2 bad usage`;
const TIMEOUT = 5 * 60_000;

/**
 * The first line of gh's error, without addresses: one for a download lets anyone who has it in, and the release PR shows this.
 * @param {string} error
 */
const reason = (error) =>
  error
    .trim()
    .split('\n')[0]
    .replace(/\w+:\/\/[^\s"']+/g, 'an address') || 'gh failed';

/**
 * One platform's pictures, from the run's artifact.
 * @param {string} repo @param {string} run @param {string} platform
 */
function download(repo, run, platform) {
  const folder = join(resolveFactoryDir(), 'app-pictures', run, platform);
  // gh refuses to write over a file, and a run that was started again has new pictures.
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  const name = `preview-${platform}`;
  const out = ghStatus(['run', 'download', run, '--repo', repo, '--name', name, '--dir', folder], {
    timeout: TIMEOUT,
  });
  if (out.status !== 0) throw new Error(reason(out.stderr));
  const files = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.png'))
    .sort();
  if (!files.length) throw new Error('its flows took no screenshot');
  return files.map((file) => ({ platform, file: join(folder, file).replaceAll('\\', '/') }));
}

/** @param {string[]} argv */
function main(argv) {
  /** @type {{ repo?: string, run?: string, platform?: string[] }} */
  let values = {};
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        repo: { type: 'string' },
        run: { type: 'string' },
        platform: { type: 'string', multiple: true },
      },
    }));
  } catch {
    // Said below.
  }
  const { repo = '', run = '', platform: platforms = [] } = values;
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    !/^\d+$/.test(run) ||
    !platforms.length ||
    !platforms.every((p) => ['android', 'ios'].includes(p))
  ) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  /** @type {{ platform: string, file: string }[]} */
  const pictures = [];
  /** @type {string[]} */
  const problems = [];
  for (const platform of new Set(platforms)) {
    try {
      pictures.push(...download(repo, run, platform));
    } catch (err) {
      const why = /** @type {Error} */ (err).message;
      problems.push(`the screenshots of ${platform} can't be read: ${why}`);
    }
  }
  const ok = !problems.length;
  process.stdout.write(`${JSON.stringify({ ok, pictures, problems }, null, 2)}\n`);
  return ok ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));

// @ts-check
// Real git repos in a temporary folder, with a bare origin, and a pretend GitHub (gh-rest/stub.mjs).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloud, recorded, removeClouds } from '../fixtures/gh-rest/cloud.mjs';

const SCRIPT = fileURLToPath(
  new URL('../../plugins/factory/scripts/adopt-repo.mjs', import.meta.url),
);
const PNPM = fileURLToPath(new URL('../bootstrap/pnpm-stub.mjs', import.meta.url));
const base = mkdtempSync(join(tmpdir(), 'factory-adopt-'));
export const removeAll = () => {
  rmSync(base, { recursive: true, force: true });
  removeClouds();
};

/** @param {string} cwd @param {string[]} args */
export function git(cwd, ...args) {
  const who = ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.test'];
  const r = spawnSync('git', [...who, '-c', 'commit.gpgsign=false', ...args], {
    ...{ cwd, encoding: 'utf8' },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Writes files, given as path to text. @param {string} dir @param {Record<string, string>} files */
export function write(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

/** A site like pocket-music-player: modules and their tests at the root, no build, no lockfile. */
export const PLAYER = {
  'README.md': '# Player\n\n    python3 serve.py\n',
  'index.html': '<script type="module" src="ipod.js"></script>\n',
  'ipod.js': 'export const volume = (v) => Math.min(1, v)\n',
  'ipod.test.js':
    "import test from 'node:test'\nimport { volume } from './ipod.js'\ntest('volume', () => { if (volume(2) !== 1) throw 1 })\n",
  'serve.py': 'print("http://127.0.0.1:8012")\n',
  'docs/notes.md': '*  notes\n',
  'docs/img/front.svg': '<svg/>\n',
  'sounds/click.js': 'export default [1,2]\n',
  'package.json':
    '{ "type": "module", "private": true, "scripts": { "start": "python3 serve.py", "test": "node --test" } }\n',
};

let count = 0;
/**
 * A repo to convert, pushed to a GitHub that has only main.
 * @param {Record<string, string>} [files]
 * @param {{ branch?: string, commit?: boolean }} [options]
 */
export function repoWith(files = PLAYER, { branch = 'main', commit = true } = {}) {
  count += 1;
  const dir = join(base, `r${count}`, 'todo-app');
  // With slashes, as in a GitHub address, on Windows too.
  const origin = join(base, `r${count}`, 'octo', 'todo-app.git').split(sep).join('/');
  mkdirSync(dir, { recursive: true });
  git(base, 'init', '-q', '--bare', '-b', branch, origin);
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'config', 'user.name', 'Owner');
  git(dir, 'config', 'user.email', 'owner@example.test');
  git(dir, 'remote', 'add', 'origin', origin);
  const intent = join(dir, '.factory', 'adopt.intent.md');
  write(dir, files);
  if (commit) {
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'The site');
    git(dir, 'push', '-q', '-u', 'origin', branch);
  }
  write(dir, { '.factory/adopt.intent.md': '# Player\n\nThe player as a phone app.\n' });
  return { dir, origin, intent };
}

/** Everything a refusal may not change: the files, and git's own but for its objects. @param {string} dir */
export function snapshot(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((file) => !/[\\/]objects[\\/]/.test(file))
    .sort()
    .map((file) => `${file} ${createHash('sha256').update(readFileSync(file)).digest('hex')}`);
}

const MOBILE = ['--platforms', 'mobile', '--app-id', 'com.acme.player', '--stores', 'ios,android'];

export const EXTENSION = [
  ...['--platforms', 'extension', '--sites', 'https://www.example.com/*,https://*.example.org/*'],
  ...['--permissions', 'alarms'],
];

/**
 * Runs the script in a repo.
 * @param {{ dir: string, intent: string }} repo
 * @param {string[]} [args]
 * @param {{ answers?: Record<string, unknown>, platform?: string[], env?: Record<string, string> }} [options]
 */
export function adopt(repo, args = [], { answers = {}, platform = MOBILE, env = {} } = {}) {
  const github = cloud({
    '': { ...recorded[''], default_branch: 'main', has_pages: false },
    '/pulls': [],
    'POST /pulls': { number: 7, html_url: 'https://github.com/octo/todo-app/pull/7' },
    ...answers,
  });
  const about = ['--title', 'Player', '--description', 'A music player.', '--intent', repo.intent];
  const r = spawnSync(process.execPath, [SCRIPT, ...platform, ...about, ...args], {
    ...{ cwd: repo.dir, encoding: 'utf8' },
    env: { ...github.env, FACTORY_PNPM_BIN: PNPM, FACTORY_NOW: '2026-12-30T12:00:00.000Z', ...env },
  });
  let json = /** @type {any} */ (null);
  try {
    json = JSON.parse(r.stdout);
  } catch {
    // Bad usage prints no JSON.
  }
  return { status: r.status, json, stdout: r.stdout, stderr: r.stderr, github };
}

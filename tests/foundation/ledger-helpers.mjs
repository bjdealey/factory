// @ts-check
// Shared helpers for the ledger CLI tests. Each test gets its own temporary .factory folder
// through FACTORY_DIR, and a fixed clock through FACTORY_NOW.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LEDGER_CLI = fileURLToPath(
  new URL('../../plugins/factory/scripts/ledger.mjs', import.meta.url),
);
export const SCHEMA_PATH = fileURLToPath(
  new URL('../../plugins/factory/schemas/ledger.schema.json', import.meta.url),
);
export const NOW = '2026-12-16T12:00:00.000Z';

/** @type {string[]} */
const created = [];

/** @returns {string} a new empty folder standing in for .factory */
export function makeFactoryDir() {
  const dir = mkdtempSync(join(tmpdir(), 'factory-ledger-'));
  created.push(dir);
  return dir;
}

/** Removes every folder made by makeFactoryDir. Call from `after()`. */
export function removeFactoryDirs() {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/**
 * @param {string} dir
 * @param {Record<string, string>} env
 */
function cliEnv(dir, env) {
  return { ...process.env, FACTORY_DIR: dir, FACTORY_NOW: NOW, ...env };
}

/**
 * Runs the ledger CLI and waits for it.
 * @param {string} dir
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 * @returns {{ code: number | null, stdout: string, stderr: string }}
 */
export function ledger(dir, args, env = {}) {
  const result = spawnSync(process.execPath, [LEDGER_CLI, ...args], {
    encoding: 'utf8',
    env: cliEnv(dir, env),
  });
  return { code: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

/**
 * Starts the ledger CLI without waiting, for concurrency tests.
 * @param {string} dir
 * @param {string[]} args
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
export function ledgerAsync(dir, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [LEDGER_CLI, ...args], { env: cliEnv(dir, {}) });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

/**
 * Creates a ledger for product "demo" in `dir` and checks that it worked.
 * @param {string} dir
 */
export function initLedger(dir) {
  const result = ledger(dir, [
    'init',
    '--product',
    'demo',
    '--repo',
    'octo/demo',
    '--platforms',
    'web,api',
  ]);
  assert.equal(result.code, 0, result.stderr);
}

/**
 * @param {string} dir
 * @returns {any}
 */
export function readLedgerFile(dir) {
  return JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
}

/**
 * @param {string} dir
 * @returns {any[]}
 */
export function readJournal(dir) {
  return readFileSync(join(dir, 'runs.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/**
 * @param {string} dir
 * @returns {string[]} names of leftover temporary, lock or lock-breaking files
 */
export function strayFiles(dir) {
  return readdirSync(dir).filter((name) => /\.(tmp|lock|break)$/.test(name));
}

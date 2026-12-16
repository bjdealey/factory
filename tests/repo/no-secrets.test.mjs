// @ts-check
// This repo is public. Fail the build if any committed file looks like it holds a credential.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const THIS_FILE = fileURLToPath(import.meta.url);

/** Patterns for credentials that must never be committed. */
export const SECRET_PATTERNS = [
  { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: 'GitHub fine-grained token', pattern: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { name: 'Anthropic key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    name: 'private key block',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/,
  },
  { name: 'Sentry auth token', pattern: /\bsntrys_[A-Za-z0-9_=+/-]{40,}/ },
];

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listFiles(dir) {
  /** @type {string[]} */
  const files = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...listFiles(full));
    else files.push(full);
  }
  return files;
}

test('no committed file contains something that looks like a credential', () => {
  const findings = [];
  for (const file of listFiles(repoRoot)) {
    if (file === THIS_FILE) continue;
    const text = readFileSync(file, 'utf8');
    for (const { name, pattern } of SECRET_PATTERNS) {
      if (pattern.test(text)) findings.push(`${relative(repoRoot, file)}: ${name}`);
    }
  }
  assert.deepEqual(findings, [], `possible secrets found:\n${findings.join('\n')}`);
});

test('the secret patterns catch realistic examples', () => {
  const samples = [
    'ghp_' + 'a'.repeat(36),
    'github_pat_' + 'B'.repeat(50),
    'sk-ant-api03-' + 'x'.repeat(30),
    'AKIA' + 'ABCDEFGHIJKLMNOP',
    '-----BEGIN PRIVATE KEY-----',
    'sntrys_' + 'y'.repeat(60),
  ];
  for (const sample of samples) {
    assert.ok(
      SECRET_PATTERNS.some(({ pattern }) => pattern.test(sample)),
      `no pattern matched ${sample.slice(0, 12)}…`,
    );
  }
});

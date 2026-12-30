// @ts-check
// 0.12.0 makes apps too, starts in the cloud and converts existing repos: nothing may still say otherwise.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** What the README, the manifests or a skill said before. */
const OLD = [
  /takes a web product from/i,
  /in Milestone 1|Milestone 1 \(/,
  /(?:mobile|iOS|Android)[^.\n]{0,40}(?:comes? later|later milestone|isn't supported|not supported yet)/i,
  /record (?:mobile|desktop) (?:or|requests)/i,
  /a new product starts on your own computer/i,
  /can't (?:be )?start(?:ed)? in (?:the cloud|a cloud session)/i,
  /only say that they need your computer/i,
  /only (?:makes|builds) (?:web|websites)/i,
];

const files = [
  ...['README.md', '.claude-plugin/marketplace.json', 'package.json'],
  ...readdirSync(join(root, 'plugins/factory'), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(?:md|json|mjs|ya?ml)$/.test(file))
    .filter((file) => !/node_modules|[\\/]vendor[\\/]/.test(file))
    .map((file) => join('plugins/factory', file)),
];

test('nothing says that the factory only makes websites, or cannot start in the cloud', () => {
  assert.ok(files.length > 100, `${files.length} files read`);
  const found = files.flatMap((file) => {
    const text = readFileSync(join(root, file), 'utf8').replace(/\s+/g, ' ');
    return OLD.filter((old) => old.test(text)).map((old) => `${file}: ${old}`);
  });
  assert.deepEqual(found, []);
});

test('the old sentences would be found', () => {
  for (const [i, said] of [
    'A Claude Code plugin that takes a web product from an idea to production',
    '`web` and `api` in Milestone 1.',
    'Mobile and desktop come later',
    'Record mobile or desktop requests under "Out of scope" as later milestones',
    'A new product starts on your own computer: creating its repo',
    "a product can't start in the cloud",
    'the setup checklists only say that they need your computer',
    'the factory only makes web products',
  ].entries())
    assert.match(said, OLD[i]);
});

test('the README covers apps, existing repos, the cloud, the accounts and what a release does', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8').replace(/\s+/g, ' ');
  for (const part of [
    '## Converting an existing repo',
    '### In a cloud session',
    '## How an app ships',
    'the Apple Developer Program, paid each year',
    'a Google Play developer account, paid once',
    'signing keys are made once in a terminal, on any computer',
    '**testers only**',
    '**There is no rollback.**',
    '### Updating a product to 0.12.0',
    '1.4.0',
  ])
    assert.ok(readme.includes(part), part);
});

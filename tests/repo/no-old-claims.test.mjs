// @ts-check
// 0.12.0 makes apps too, starts in the cloud and converts existing repos, and 0.13.0 makes extensions: nothing may
// still say otherwise.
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
  /a website, or an iPhone and Android app/i,
  /stages are there for websites and apps,/i,
  /(?:is|it's|be) a website or an app[,.]/i,
  /One product is one or the other/i,
  /no template for (?:a )?browser extensions?/i,
];

const files = [
  ...['README.md', '.claude-plugin/marketplace.json', 'package.json'],
  ...readdirSync(join(root, 'plugins/factory'), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(?:md|json|mjs|ya?ml)$/.test(file))
    .filter((file) => !/node_modules|[\\/]vendor[\\/]/.test(file))
    .map((file) => join('plugins/factory', file)),
];

test('nothing says that the factory only makes websites and apps, or cannot start in the cloud', () => {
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
    'Takes a product - a website, or an iPhone and Android app - from idea to production',
    'All stages are there for websites and apps, from start to support',
    'A product is a website or an app, not both.',
    'One product is one or the other: if they want both',
    'the factory has no template for browser extensions',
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

test('the README covers extensions: their access, sample pages, updates by hand and what is not there', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8').replace(/\s+/g, ' ');
  for (const part of [
    '## How an extension ships',
    'Every site and permission is listed at the top of the spec PR',
    'its background part can still read the whole host',
    "**It's tested on sample pages, not on the live site.**",
    '| install it |',
    '| update it |',
    '| go back |',
    '**No browser updates it by itself**',
    'the Chrome Web Store and Edge Add-ons, automatic updates, Firefox, Safari, error reporting through Sentry',
    "**An extension can't be added to a repo that has code.**",
    "### What hasn't been tried",
    '### Updating a product to 0.13.0',
  ])
    assert.ok(readme.includes(part), part);
});

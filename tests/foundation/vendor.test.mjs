// @ts-check
// T11b: bundled third-party skills keep their licences and stay byte-identical to upstream.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

const PLUGIN = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
const VENDOR = join(PLUGIN, 'skills', 'vendor');
const skills = readdirSync(VENDOR).filter((name) => statSync(join(VENDOR, name)).isDirectory());

/**
 * The hash git gives a file's contents (`git hash-object`).
 * @param {string} path
 */
function gitBlobSha(path) {
  const data = readFileSync(path);
  return createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
}

/**
 * @param {string} dir
 * @returns {string[]} paths relative to dir, with forward slashes
 */
function listFiles(dir) {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => statSync(join(dir, name)).isFile())
    .map((name) => relative(dir, join(dir, name)).split(sep).join('/'))
    .sort();
}

describe('vendored skills', () => {
  test('there are exactly the two planned skills', () => {
    assert.deepEqual(skills.sort(), ['verification-before-completion', 'webapp-testing']);
  });

  test('plugin.json lists the vendor folder as a skills path', () => {
    const manifest = JSON.parse(
      readFileSync(join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'),
    );
    assert.ok(manifest.skills?.includes('./skills/vendor/'));
  });

  for (const name of skills) {
    describe(name, () => {
      const dir = join(VENDOR, name);
      const source = readFileSync(join(dir, 'SOURCE.md'), 'utf8');
      const table = [...source.matchAll(/^\| `([^`]+)` \| .+? \| `([0-9a-f]{40})` \|$/gm)].map(
        (match) => ({ file: match[1], sha: match[2] }),
      );

      test('has a licence file and a SOURCE.md naming the upstream commit', () => {
        const files = listFiles(dir);
        assert.ok(files.includes('LICENSE') || files.includes('LICENSE.txt'), files.join(', '));
        assert.match(source, /\*\*Repository and commit:\*\* `[\w.-]+\/[\w.-]+` at `[0-9a-f]{40}`/);
      });

      test('every file is listed in SOURCE.md and matches its upstream hash', () => {
        const files = listFiles(dir).filter((file) => file !== 'SOURCE.md');
        assert.deepEqual(table.map((row) => row.file).sort(), files);
        for (const row of table) {
          assert.equal(
            gitBlobSha(join(dir, row.file)),
            row.sha,
            `${row.file} differs from upstream`,
          );
        }
      });

      test('SKILL.md is named after its folder, so it is called as factory:<name>', () => {
        const skill = readFileSync(join(dir, 'SKILL.md'), 'utf8');
        assert.match(skill, new RegExp(`^---\\n(?:.*\\n)*?name: ${name}\\n`));
      });

      test('NOTICE.md credits it', () => {
        assert.match(readFileSync(join(VENDOR, 'NOTICE.md'), 'utf8'), new RegExp(`\`${name}\``));
      });
    });
  }
});

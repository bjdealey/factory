// @ts-check
// T42: the Verify findings schema, and the two agents Verify runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validate } from '../../plugins/factory/scripts/lib/schema.mjs';
import { finding } from './harness.mjs';

const PLUGIN = fileURLToPath(new URL('../../plugins/factory/', import.meta.url));
const SCHEMA = JSON.parse(
  readFileSync(join(PLUGIN, 'schemas', 'verify-findings.schema.json'), 'utf8'),
);

describe('verify-findings.schema.json', () => {
  it('accepts a clean result and one with every kind of entry', () => {
    assert.deepEqual(validate(SCHEMA, { blocking: [], warnings: [], evidence: [] }), []);
    const full = {
      blocking: [
        finding(),
        finding({ fixBy: 'you', risk: 'high', area: 'api', files: [] }),
        finding({ area: 'mobile' }),
        finding({ area: 'extension' }),
      ],
      warnings: ['README mentions a script that no longer exists'],
      evidence: [{ label: 'E2E', detail: '41/42 passed against staging', url: '' }],
    };
    assert.deepEqual(validate(SCHEMA, full), []);
  });

  it('rejects a finding without a way to fix it or a known owner', () => {
    const { fix, ...noFix } = finding();
    void fix;
    assert.notDeepEqual(validate(SCHEMA, { blocking: [noFix], warnings: [], evidence: [] }), []);
    const bad = finding({ fixBy: 'someone' });
    assert.notDeepEqual(validate(SCHEMA, { blocking: [bad], warnings: [], evidence: [] }), []);
  });

  it('rejects unknown risks, areas and keys, and more than 5 files', () => {
    for (const extra of [
      { risk: 'critical' },
      { area: 'desktop' },
      { severity: 'high' },
      { files: ['a', 'b', 'c', 'd', 'e', 'f'] },
    ]) {
      const result = { blocking: [finding(extra)], warnings: [], evidence: [] };
      assert.notDeepEqual(validate(SCHEMA, result), [], JSON.stringify(extra));
    }
  });

  it('needs all three lists, so a check that found nothing still says so', () => {
    assert.notDeepEqual(validate(SCHEMA, { blocking: [] }), []);
  });

  it('can be passed to agent() as is: no $ref, required keys all declared', () => {
    /** @param {any} node */
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      assert.ok(!('$ref' in node), 'agent() schemas must be self-contained');
      if (Array.isArray(node.required)) {
        for (const key of node.required) assert.ok(key in node.properties, key);
      }
      Object.values(node).forEach(walk);
    };
    walk(SCHEMA);
  });
});

/** @param {string} name */
function frontmatter(name) {
  const text = readFileSync(join(PLUGIN, 'agents', `${name}.md`), 'utf8');
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r\n/g, '\n'));
  assert.ok(block, `${name}.md has frontmatter`);
  /** @type {Record<string, string>} */
  const fields = {};
  for (const line of block[1].split('\n')) {
    const m = /^(\w+):\s*(.*)$/.exec(line);
    if (m) fields[m[1]] = m[2];
  }
  return { fields, body: text.slice(block[0].length) };
}

describe('Verify agents', () => {
  it('tester runs on Sonnet by default and cannot write files', () => {
    const { fields, body } = frontmatter('tester');
    assert.equal(fields.name, 'tester');
    assert.equal(fields.model, 'sonnet');
    const tools = fields.tools.split(',').map((t) => t.trim());
    assert.ok(!tools.includes('Write') && !tools.includes('Edit'), fields.tools);
    assert.match(body, /staging/);
    assert.match(body, /public/);
  });

  it('release-lead runs on Opus, opens the version bump PR and never merges anything (T36)', () => {
    const { fields, body } = frontmatter('release-lead');
    assert.equal(fields.name, 'release-lead');
    assert.equal(fields.model, 'opus');
    assert.match(body, /release-version\.mjs/);
    assert.match(
      body,
      /gh\.mjs" pr create --base develop --title "chore: bump version to <version>"/,
    );
    assert.match(body, /\*\*Don't merge it\*\*/);
    assert.doesNotMatch(body, /gh pr merge/);
  });
});

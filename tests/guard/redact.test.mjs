// @ts-check
// T17: what guard.log masks. Every value here is made up.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { redact } from '../../plugins/factory/guard/lib/redact.mjs';

const fake = (/** @type {string} */ prefix, n = 36) => prefix + 'a1B2c3D4e5'.repeat(6).slice(0, n);

describe('redact', () => {
  const masked = {
    'GitHub classic token': `gh api user -H "Authorization: token ${fake('ghp_')}"`,
    'GitHub fine-grained token': `GH_TOKEN=${fake('github_pat_', 60)} gh pr list`,
    'GitHub app token': `echo ${fake('ghs_')}`,
    'Anthropic key': `curl -H "x-api-key: ${fake('sk-ant-api03-', 40)}" https://api.anthropic.com`,
    'Slack token': `curl -d token=${fake('xoxb-', 30)}`,
    'AWS access key id': `aws configure set aws_access_key_id ${'AKIA' + 'ABCDEFGHIJKLMNOP'}`,
    JWT: `curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"`,
    'password in a URL': 'git clone https://someone:hunter2hunter2@example.com/repo.git',
    'bearer value': 'curl -H "Authorization: Bearer abcdefghijklmnopqrstuv"',
    '--token flag': 'railway login --token abcdef123456',
    '--password= flag': "psql --password='letmein-now'",
    'secret-named variable': 'RAILWAY_TOKEN=abc123 railway up -e staging',
    'secret-named variable, quoted': 'export SENTRY_AUTH_TOKEN="value with spaces"',
    'PowerShell env assignment': "$env:API_KEY = 'zzzz-yyyy'",
    'opaque key of unknown format': 'deploy --key 3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a',
  };
  for (const [name, text] of Object.entries(masked)) {
    it(`masks a ${name}`, () => {
      const out = redact(text);
      assert.notEqual(out, text);
      assert.match(out, /\[redacted\]/);
    });
  }

  it('removes the whole secret, not part of it', () => {
    const token = fake('ghp_');
    const out = redact(`GH_TOKEN=${token} git push https://x:${token}@github.com/o/r.git`);
    assert.ok(!out.includes(token.slice(4)), out);
    assert.ok(!out.includes(token.slice(10, 30)), out);
  });

  const unchanged = [
    'git push -u origin feat/12-thing',
    'gh pr merge 7 --squash --delete-branch',
    'railway up -e staging --ci',
    'pnpm -s factory:check',
    'eas update --channel preview --message "fix login"',
    'cat .claude/settings.json',
    'node "${CLAUDE_PROJECT_DIR}/.factory/hooks/guard.mjs"',
    'gh api repos/o/r/pulls/5/merge -X PUT',
    'echo $GITHUB_TOKEN',
    'TOKEN_FILE=path.txt',
  ];
  for (const text of unchanged) {
    it(`leaves ordinary text alone: ${text}`, () => {
      // A variable *name* that says TOKEN keeps its value masked; a reference ($GITHUB_TOKEN) has no value.
      const expected = text === 'TOKEN_FILE=path.txt' ? 'TOKEN_FILE=[redacted]' : text;
      assert.equal(redact(text), expected);
    });
  }

  it('accepts any value and returns a string', () => {
    // @ts-expect-error: checking a wrong type at run time
    assert.equal(redact(42), '42');
  });
});

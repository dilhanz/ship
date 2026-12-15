/**
 * Worktree-aware lookup — the structural pins.
 *
 * `/ship:ledger`, `/ship:status`, and `/ship:go` share one helper
 * (`ship/find-features.cjs`) that derives every feature's location from
 * `git worktree list --porcelain` on each read. The behavioral coverage lives
 * in `tests/find-features.test.js`; this file checks that the helper exists,
 * that it never exits explicitly, and that the consumer skills declare the
 * tools they need to call it.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(repoRoot, rel));
const allowedTools = (rel) => {
  const m = /^allowed-tools:\s*(.+)$/m.exec(readSrc(rel));
  assert.ok(m, `${rel} must declare allowed-tools`);
  return m[1];
};

// ---------------------------------------------------------------------------
// The helper
// ---------------------------------------------------------------------------

describe('worktree-aware lookup — the helper exists and never exits early', () => {
  const helper = 'ship/find-features.cjs';

  it('ship/find-features.cjs is present', () => {
    assert.ok(exists(helper), 'the three consumer skills shell out to this path');
  });

  it('never calls process.exit — stdout to a pipe can truncate on an explicit exit', () => {
    const code = readSrc(helper)
      .split('\n')
      .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
      .join('\n');
    assert.ok(!/process\.exit\(/.test(code),
      'the skills read one JSON line through a pipe, and an explicit exit can truncate it');
  });
});

// ---------------------------------------------------------------------------
// The consumers
// ---------------------------------------------------------------------------

describe('worktree-aware lookup — three consumers call the helper', () => {
  const consumers = ['skills/ledger/SKILL.md', 'skills/status/SKILL.md', 'skills/go/SKILL.md'];

  for (const rel of consumers) {
    it(`${rel} declares Bash so it can run the helper`, () => {
      assert.ok(/\bBash\b/.test(allowedTools(rel)), 'the helper is a shell-out; there is no other way to call it');
    });
  }
});

describe('worktree-aware lookup — status', () => {
  const rel = 'skills/status/SKILL.md';

  it('stays read-only', () => {
    assert.ok(!/\b(Write|Edit)\b/.test(allowedTools(rel)), 'status gained Bash for the helper and nothing that writes');
  });
});

/**
 * Frontmatter of the skills that touch the ledger.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(repoRoot, rel));

// ---------------------------------------------------------------------------
// The ledger skill
// ---------------------------------------------------------------------------

describe('ledger — the skill exists and is user-invocable', () => {
  it('skills/ledger/SKILL.md is present with a bare name', () => {
    assert.ok(exists('skills/ledger/SKILL.md'), 'the ledger skill must exist');
    const c = readSrc('skills/ledger/SKILL.md');
    assert.match(c, /^name:\s*ledger\s*$/m, 'name must be the bare directory name — the loader adds the ship: prefix');
  });

  it('the description is trigger-shaped so semantic matching finds it', () => {
    const c = readSrc('skills/ledger/SKILL.md');
    const m = /^description:\s*(.+)$/m.exec(c);
    assert.ok(m, 'a description is required');
    assert.match(m[1], /Use when/i, 'descriptions use the "Use when..." trigger-condition format');
  });

  it('it declares the tools it actually needs and nothing that writes code', () => {
    const tools = /^allowed-tools:\s*(.+)$/m.exec(readSrc('skills/ledger/SKILL.md'))[1];
    for (const t of ['Read', 'Write', 'Edit', 'Glob']) {
      assert.ok(tools.includes(t), `ledger needs ${t}`);
    }
    assert.ok(!/\bAgent\b/.test(tools),
      'the ledger is a one-file edit — delegating it to a subagent is the weight this release removed');
  });
});

// ---------------------------------------------------------------------------
// Brainstorm in main, build in a worktree
// ---------------------------------------------------------------------------

describe('start — the worktree handoff', () => {
  const c = readSrc('skills/start/SKILL.md');

  it('declares the tools the offer needs', () => {
    const tools = /^allowed-tools:\s*(.+)$/m.exec(c)[1];
    assert.ok(/AskUserQuestion/.test(tools), 'the offer is a question, not an assumption');
    assert.ok(/EnterWorktree/.test(tools), 'entering the worktree needs the tool');
  });
});

/**
 * Headless-mode doctrine — structural checks.
 *
 * The contract lives in ship/docs/headless.md; the go skill conforms to it.
 * These tests check that the contract doc exists and that the go skill's
 * frontmatter grants the tools the headless wait rule needs.
 *
 * Scoped to the canonical `skills/` and `ship/` trees only — never the
 * legacy `.claude/` mirrors or `.planning/` documents.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

describe('headless doctrine — contract doc exists and is referenced', () => {
  it('ship/docs/headless.md exists', () => {
    assert.ok(fs.existsSync(path.join(repoRoot, 'ship/docs/headless.md')),
      'the contract of record must live at ship/docs/headless.md');
  });
});

/**
 * The workflow wait rule. The Workflow tool launches in the background and
 * returns a Task ID, not a result — so a headless turn that ends right after
 * invoking it exits having reconciled nothing, whatever the workflow later
 * does. The go skill must hold the tools that rule calls.
 */
describe('headless doctrine — the turn never ends mid-workflow', () => {
  it('go declares TaskStop in allowed-tools and no longer depends on TaskOutput', () => {
    const fm = readSrc('skills/go/SKILL.md').split('---')[1];
    assert.ok(!/allowed-tools:.*\bTaskOutput\b/.test(fm),
      'current Claude Code builds have no TaskOutput tool; listing it implies a wait the skill cannot make');
    assert.ok(/allowed-tools:.*\bTaskStop\b/.test(fm),
      'the wait-cap path calls TaskStop, so it must be in allowed-tools');
    assert.ok(/allowed-tools:.*\bToolSearch\b/.test(fm),
      'the rule tells go to load deferred TaskStop with ToolSearch, so it must be in allowed-tools too');
  });
});

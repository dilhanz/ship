/**
 * v5 doctrine — structural checks.
 *
 * Written by the ship-verifier for the rules-not-babysitting feature:
 *   1. The brainstorm is a start-skill reference with no model pin, not an agent
 *   2. CHANGELOG heading agrees with ship/VERSION
 *
 * Scoped to canonical `skills/` and `agents/` trees only — never the legacy
 * `.claude/` mirrors or `.planning/` documents.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

describe('v5 wiring — residual scaffolding gone', () => {
  it('brainstorm has no model pin', () => {
    // The brainstorm runs inline in /ship:start, so the start skill's model applies.
    const c = readSrc('skills/start/references/brainstorm.md');
    assert.ok(!/^model:/m.test(c), 'the brainstorm reference must not pin a model');
    const fm = readSrc('skills/start/SKILL.md').split('---')[1];
    assert.ok(!/^model:/m.test(fm), 'the start skill must not pin a model');
  });

  it('brainstorm is a start-skill reference, not a spawnable agent', () => {
    // AskUserQuestion fails inside a subagent, so the interview must not be
    // discoverable as one.
    assert.ok(!fs.existsSync(path.join(repoRoot, 'agents/ship-brainstormer.md')),
      'agents/ship-brainstormer.md must not exist');
    const start = readSrc('skills/start/SKILL.md');
    assert.ok(start.includes('skills/start/references/brainstorm.md'), 'start reads the brainstorm reference');
    assert.match(start.split('---')[1], /^allowed-tools:.*\bGrep\b/m, 'start can Grep while exploring');
  });
});

describe('v5 wiring — release integrity', () => {
  it('CHANGELOG heading matches ship/VERSION', () => {
    const version = readSrc('ship/VERSION').trim();
    assert.ok(new RegExp(`^## ${version.replace(/\./g, '\\.')}$`, 'm').test(readSrc('CHANGELOG.md')),
      `CHANGELOG.md carries a ## ${version} heading`);
  });
});

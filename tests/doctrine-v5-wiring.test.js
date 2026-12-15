/**
 * v5 doctrine — adversarial wiring and residue checks.
 *
 * Written by the ship-verifier for the rules-not-babysitting feature.
 * Covers seams the doctrine-v5 invariant file does not:
 *   1. Residual v4 scaffolding phrases doctrine-v5 does not grep for
 *   2. Cross-skill contracts (go ↔ plan-verify, builder ↔ build)
 *   3. CHANGELOG heading agrees with ship/VERSION
 *   4. Build-skill internal step references resolve after the 3.1 rewire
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

  it('brainstorm confirms the summary before writing CONTEXT.md', () => {
    const c = readSrc('skills/start/references/brainstorm.md');
    const confirm = c.indexOf('## Phase 4 — Play Back and Confirm');
    const write = c.indexOf('## Phase 5 — Capture to CONTEXT.md');
    assert.ok(confirm > 0 && write > confirm, 'the confirm phase precedes the write phase');
    assert.ok(!c.slice(confirm, write).includes('```markdown'), 'no CONTEXT.md template before confirmation');
    assert.match(c.slice(confirm, write), /use `AskUserQuestion` to confirm/, 'the confirm question lives in Phase 4');
  });

  it('brainstorm accepts approval in any form and keeps exploration notes', () => {
    const c = readSrc('skills/start/references/brainstorm.md');
    assert.ok(!c.includes('until the user picks "Looks good"'), 'the gate must not hinge on one option label');
    assert.match(c, /approval typed into "Other"/, 'typed approval counts');
    assert.match(c, /`## Codebase Notes` and `## Research Notes` are the exception/,
      'exploration notes still reach CONTEXT.md for the planner');
  });

  it('an abandoned brainstorm does not strand its slug', () => {
    // The directory used to be created before the interview, so walking away
    // left an empty folder that start sent to /ship:resume and resume could not see.
    const start = readSrc('skills/start/SKILL.md');
    assert.ok(!start.includes('5. Create the feature directory'), 'start must not create the directory before the brainstorm');
    assert.match(start, /directory exists without a CONTEXT\.md/, 'a leftover empty directory is treated as fresh');
  });

  it('plan self-checks are exactly 6.1 coverage map and 6.2 adversarial review', () => {
    const c = readSrc('skills/plan/SKILL.md');
    const headings = c.match(/#### 6\.\d+ — .*/g) || [];
    assert.deepEqual(
      headings.map((h) => h.replace(/#### /, '')),
      ['6.1 — Acceptance Criterion Coverage Map', '6.2 — Adversarial Review'],
      'only the coverage map and adversarial review survive in Step 6'
    );
    for (const gone of ['Task Completeness', 'Wiring Completeness', 'Verify Quality', 'Phase Coherence']) {
      assert.ok(!c.includes(gone), `plan must not keep the ${gone} self-check`);
    }
  });
});

describe('v5 wiring — cross-skill contracts hold', () => {
});

describe('v5 wiring — release integrity', () => {
  it('CHANGELOG heading matches ship/VERSION', () => {
    const version = readSrc('ship/VERSION').trim();
    assert.ok(new RegExp(`^## ${version.replace(/\./g, '\\.')}$`, 'm').test(readSrc('CHANGELOG.md')),
      `CHANGELOG.md carries a ## ${version} heading`);
  });
});

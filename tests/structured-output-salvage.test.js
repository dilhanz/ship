/**
 * Structured output + salvage retry invariants.
 *
 * A reviewer that dies before returning its result is retried from a durable
 * scratch record instead of from scratch. That only works when the review
 * agents can write the record and have the turns to finish, and when the
 * workflow's prompt builders do not crash on the retry path.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

describe('salvage retry — reviewer', () => {
  const reviewer = () => readSrc('agents/ship-reviewer.md');

  it('reviewer can write its scratch record', () => {
    const front = reviewer().split('---')[1];
    assert.match(front, /tools:.*\bWrite\b/,
      'reviewer needs Write to persist findings before returning');
  });
});

describe('salvage retry — verifier', () => {
  it('the plugin-root reference in go.workflow.js is escaped', () => {
    // Every prompt builder is a JS template literal, so a bare
    // ${CLAUDE_PLUGIN_ROOT} is an identifier reference that throws
    // ReferenceError when the prompt is built — on the retry path only, i.e.
    // exactly when the run is already in trouble. node --check cannot see it:
    // the bare form is valid syntax.
    const c = readSrc('ship/workflows/go.workflow.js');
    assert.ok(c.includes('\\${CLAUDE_PLUGIN_ROOT}'),
      'the helper must be invoked through the plugin root, escaped so the literal reaches the agent');
    // Both halves matter: the presence check alone passes a file carrying one
    // escaped and one unescaped reference.
    assert.ok(!/(^|[^\\])\$\{CLAUDE_PLUGIN_ROOT\}/.test(c),
      'an unescaped ${CLAUDE_PLUGIN_ROOT} would crash the build spine at prompt-build time');
  });

});

describe('salvage retry — plan workflow', () => {
  it('review agents carry a turn budget that a real review fits inside', () => {
    // Regression guard: at maxTurns 30, three consecutive ship-plan-reviewer runs
    // on rpfs stopped at exactly 30 turns with no verdict and no error — a hard
    // harness cut, misdiagnosed twice as a transport error and a token budget.
    // The review that finally landed took 33. Do not lower these without evidence.
    for (const agent of ['ship-plan-reviewer', 'ship-reviewer']) {
      const fm = readSrc(`agents/${agent}.md`).split('---')[1];
      const turns = Number(/maxTurns:\s*(\d+)/.exec(fm)[1]);
      assert.ok(turns >= 60,
        `${agent} needs headroom above the ~33 turns a real review costs, got ${turns}`);
    }
  });

  it('plan reviewer can write its scratch record but nothing else', () => {
    const c = readSrc('agents/ship-plan-reviewer.md');
    assert.match(c.split('---')[1], /tools:.*\bWrite\b/, 'plan reviewer needs Write for the scratch record');
    const gate = c.split('<HARD-GATE>')[1].split('</HARD-GATE>')[0];
    assert.ok(/never PLAN\.md/.test(gate),
      'the plan reviewer gaining Write must not become able to revise the plan it reviews');
    assert.ok(gate.includes('.review-scratch/'), 'the gate must name the single permitted write path');
  });

});

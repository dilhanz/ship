// Behavior tests for verify-checklist-gate: the go workflow downgrades a PASS or
// INCONCLUSIVE verdict that still carries an Open bug at medium or above, a
// failed checklist row, or a failed trial merge (a low is Left open and does
// not fail), the criteria-only depth block is empty at full depth, and the
// verifier runs at 80 turns.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const agent = () => readSrc('agents/ship-verifier.md');
const goSrc = () => readSrc('ship/workflows/go.workflow.js');

describe('verify-checklist-gate: verifier turn budget', () => {
  it('the verifier frontmatter declares maxTurns: 80', () => {
    const front = agent().split('---')[1];
    assert.match(front, /^maxTurns: 80$/m);
  });
});

// ---------------------------------------------------------------------------
// The workflow guard: a PASS/INCONCLUSIVE verdict that carries Open bugs, a
// failed checklist row, or a failed trial merge is downgraded to FAIL. Run the
// real workflow with a scripted agent (same harness as
// go-path-reliability-carried.test.js).
// ---------------------------------------------------------------------------

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

const runWorkflowWithVerdict = async (verifierResult) => {
  const run = new AsyncFunction(
    'args', 'agent', 'log', 'phase',
    goSrc().replace(/^export const meta/m, 'const meta'),
  );
  const logs = [];
  const agent = async (prompt, opts) => {
    const label = opts.label || '';
    if (label.startsWith('build:')) {
      return { feature: 'demo', status: 'COMPLETE', tasks_completed: 1, tasks_total: 1, commits: ['abc1234'] };
    }
    if (label.startsWith('review:')) {
      return {
        feature: 'demo', status: 'APPROVED', findings: [],
        verify_runs: [{ command: 'node --test', exit_code: 0, verdict: 'pass' }],
        files_reviewed: ['x'],
      };
    }
    if (label === 'verify') return verifierResult;
    throw new Error(`unexpected agent call: ${label}`);
  };
  const result = await run(
    { feature: 'demo', phases: [{ id: '1', name: 'one' }] },
    agent, (m) => logs.push(m), () => {},
  );
  return { result, logs };
};

const bug = (severity) => ({ severity, category: 'logic', description: `${severity} bug`, file: 'a.js', evidence: 'repro' });
const base = { feature: 'demo', criteria_total: 7, criteria_passed: 7, criteria_failed: 0, criteria_inconclusive: 0 };

describe('verify-checklist-gate: go.workflow downgrades a dishonest PASS', () => {
  it('PASS 7/7 shape — PASS 7/7 with a medium and 3 lows becomes FAIL on the medium', async () => {
    const { result } = await runWorkflowWithVerdict({
      ...base, status: 'PASS', bugs: [bug('medium'), bug('low'), bug('low'), bug('low')],
    });
    assert.equal(result.verdict.status, 'FAIL');
    assert.equal(result.verdict.downgraded_from, 'PASS');
    assert.match(result.verdict.downgrade_reason, /\b1 open bug/);
    assert.equal(result.verdict.bugs.length, 4, 'the bugs travel with the downgraded verdict');
  });

  it('INCONCLUSIVE with one medium bug becomes FAIL', async () => {
    const { result } = await runWorkflowWithVerdict({
      ...base, criteria_passed: 6, criteria_inconclusive: 1, status: 'INCONCLUSIVE', bugs: [bug('medium')],
    });
    assert.equal(result.verdict.status, 'FAIL');
    assert.equal(result.verdict.downgraded_from, 'INCONCLUSIVE');
    assert.match(result.verdict.downgrade_reason, /\b1 open bug/);
  });

  it('PASS 7/7 with only Left-open lows stays PASS, lows kept on the verdict', async () => {
    const lowsOnly = { ...base, status: 'PASS', bugs: [bug('low'), bug('low')] };
    const { result } = await runWorkflowWithVerdict(lowsOnly);
    assert.equal(result.verdict.status, 'PASS');
    assert.equal(result.verdict.downgraded_from, undefined);
    assert.equal(result.verdict, lowsOnly, 'a lows-only PASS is the same object');
    assert.equal(result.verdict.bugs.length, 2, 'the lows are still reported');
  });

  it('INCONCLUSIVE with only a low stays INCONCLUSIVE', async () => {
    const { result } = await runWorkflowWithVerdict({
      ...base, criteria_passed: 6, criteria_inconclusive: 1, status: 'INCONCLUSIVE', bugs: [bug('low')],
    });
    assert.equal(result.verdict.status, 'INCONCLUSIVE');
    assert.equal(result.verdict.downgraded_from, undefined);
  });

  it('PASS with no bugs but a FAIL checklist row becomes FAIL', async () => {
    const { result } = await runWorkflowWithVerdict({
      ...base, status: 'PASS', bugs: [],
      checklist: [
        { item: 'docs match code', source: 'generic', verdict: 'PASS', evidence: 'ok' },
        { item: 'migrations reversible', source: 'repo', verdict: 'FAIL', evidence: 'no down' },
      ],
    });
    assert.equal(result.verdict.status, 'FAIL');
    assert.equal(result.verdict.downgraded_from, 'PASS');
    assert.match(result.verdict.downgrade_reason, /1 failed checklist item/);
  });

  it('PASS with a failed trial merge becomes FAIL', async () => {
    const { result } = await runWorkflowWithVerdict({
      ...base, status: 'PASS', bugs: [],
      trial_merge: { outcome: 'FAIL', target: 'origin/main', command: 'npm test', evidence: 'conflict' },
    });
    assert.equal(result.verdict.status, 'FAIL');
    assert.equal(result.verdict.downgraded_from, 'PASS');
    assert.match(result.verdict.downgrade_reason, /trial merge failed/);
  });

  it('a clean PASS stays PASS, untouched', async () => {
    const clean = {
      ...base, status: 'PASS', bugs: [],
      checklist: [{ item: 'docs match code', source: 'generic', verdict: 'PASS', evidence: 'ok' }],
      trial_merge: { outcome: 'PASS', target: 'main', command: 'npm test', evidence: 'green' },
    };
    const { result } = await runWorkflowWithVerdict(clean);
    assert.equal(result.verdict.status, 'PASS');
    assert.equal(result.verdict.downgraded_from, undefined);
    assert.equal(result.verdict, clean, 'a clean PASS is the same object');
  });

  it('a FAIL stays FAIL with no downgraded_from', async () => {
    const failed = { ...base, criteria_passed: 6, criteria_failed: 1, status: 'FAIL', bugs: [bug('high')] };
    const { result } = await runWorkflowWithVerdict(failed);
    assert.equal(result.verdict.status, 'FAIL');
    assert.equal(result.verdict.downgraded_from, undefined);
    assert.equal(result.verdict, failed, 'a FAIL verdict is the same object');
  });
});

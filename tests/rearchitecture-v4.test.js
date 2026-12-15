/**
 * v4.0.0 re-architecture invariants.
 *
 * Covers the 4-agent roster and version agreement. Also dry-runs the go workflow control flow.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

// ---------------------------------------------------------------------------
// Structure — agent roster
// ---------------------------------------------------------------------------

describe('v4 — agent roster', () => {
  it('exactly the 4 expected agents exist', () => {
    const agents = fs.readdirSync(path.join(repoRoot, 'agents')).filter((f) => f.endsWith('.md')).sort();
    assert.deepEqual(agents, [
      'ship-builder.md',
      'ship-plan-reviewer.md',
      'ship-reviewer.md',
      'ship-verifier.md',
    ]);
  });
});

// ---------------------------------------------------------------------------
// Surviving behaviours that must NOT regress
// ---------------------------------------------------------------------------

describe('v4 — surviving behaviours', () => {
  it('version files agree with ship/VERSION', () => {
    const version = readSrc('ship/VERSION').trim();
    // The v4 architecture is what this file pins; the version only has to be at
    // or past it, so a major bump does not falsely fail an architecture test.
    assert.ok(Number(version.split('.')[0]) >= 4, `ship/VERSION at or past the v4 line, got ${version}`);
    assert.equal(JSON.parse(readSrc('.claude-plugin/plugin.json')).version, version, `plugin.json at ${version}`);
    assert.equal(JSON.parse(readSrc('package.json')).version, version, `package.json at ${version}`);
  });
});

// ---------------------------------------------------------------------------
// Workflow control-flow dry-run (stubbed agent/phase/log)
// ---------------------------------------------------------------------------

describe('v4 — go workflow control flow', () => {
  // Mirror the engine: strip `export` from meta, run the body in an async fn
  // with the engine globals injected.
  let src = readSrc('ship/workflows/go.workflow.js').replace('export const meta', 'const meta');

  function runWorkflow(args, scenario) {
    const calls = [];
    // A scenario value may be a function (called with the label) so tests can
    // simulate throwing agents — e.g. the flaky final-JSON schema wrapper.
    const agent = async (prompt, opts = {}) => {
      const label = opts.label || '';
      calls.push(label);
      for (const k of Object.keys(scenario)) {
        if (k !== '__default' && label.startsWith(k)) {
          return typeof scenario[k] === 'function' ? scenario[k](label) : scenario[k];
        }
      }
      return scenario.__default;
    };
    const phase = () => {};
    const log = () => {};
    const parallel = async (thunks) => Promise.all(thunks.map((t) => t()));
    const pipeline = async () => { throw new Error('pipeline not expected'); };
    const budget = { total: null, spent: () => 0, remaining: () => Infinity };
    const fn = new Function('args', 'phase', 'log', 'parallel', 'pipeline', 'agent', 'budget',
      `return (async () => { ${src}\n })()`);
    return fn(args, phase, log, parallel, pipeline, agent, budget).then((result) => ({ result, calls }));
  }

  const COMPLETE = { feature: 'f', status: 'COMPLETE', tasks_completed: 2, tasks_total: 2, commits: ['abc1234'] };
  // Carries the evidence fields the schema requires: a re-review with neither
  // is treated as no re-review (v5.26.0), and this fixture stands in for one.
  const APPROVED = { feature: 'f', status: 'APPROVED', findings: [],
    verify_runs: [{ command: 'npm test', verdict: 'pass', exit_code: 0 }], files_reviewed: ['x.js'] };
  const NEEDS = { feature: 'f', status: 'NEEDS_FIXES', findings: [{ severity: 'high', file: 'x.js:1', description: 'bug' }] };
  const VERDICT = { feature: 'f', status: 'PASS', criteria_total: 3, criteria_passed: 3 };
  const CHECKPOINT = { feature: 'f', status: 'CHECKPOINT', tasks_completed: 0, tasks_total: 2, commits: [] };

  it('happy path: builds each phase then verifies', async () => {
    const { result, calls } = await runWorkflow(
      { feature: 'f', phases: [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }] },
      { 'build': COMPLETE, 'review': APPROVED, 'verify': VERDICT, __default: APPROVED });
    assert.deepEqual(calls, ['build:p1', 'review:p1', 'build:p2', 'review:p2', 'verify']);
    assert.equal(result.stoppedAt, null);
    assert.equal(result.completed.length, 2);
    assert.equal(result.verdict.status, 'PASS');
  });

  it('review NEEDS_FIXES triggers one fix round + re-review', async () => {
    const { result, calls } = await runWorkflow(
      { feature: 'f', phases: [{ id: 'p1', name: 'A' }] },
      { 'build:': COMPLETE, 'review:': NEEDS, 'fix:': COMPLETE, 'rereview:': APPROVED, 'verify': VERDICT, __default: APPROVED });
    assert.deepEqual(calls, ['build:p1', 'review:p1', 'fix:p1', 'rereview:p1', 'verify']);
    assert.equal(result.completed[0].fixApplied, true);
    assert.equal(result.completed[0].unresolved.length, 0);
  });

  it('build CHECKPOINT stops the loop before verify', async () => {
    const { result, calls } = await runWorkflow(
      { feature: 'f', phases: [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }] },
      { 'build:p1': CHECKPOINT, 'build': COMPLETE, 'review': APPROVED, 'verify': VERDICT, __default: APPROVED });
    assert.deepEqual(calls, ['build:p1']);
    assert.equal(result.stoppedAt.phase.id, 'p1');
    assert.equal(result.verdict, null);
  });

  it('empty phase list (verify-only) skips straight to verify', async () => {
    const { result, calls } = await runWorkflow(
      { feature: 'f', phases: [] },
      { 'verify': VERDICT, __default: APPROVED });
    assert.deepEqual(calls, ['verify']);
    assert.equal(result.verdict.status, 'PASS');
  });

  it('null build result (agent skipped/died) stops the loop', async () => {
    const { result } = await runWorkflow(
      { feature: 'f', phases: [{ id: 'p1', name: 'A' }] },
      { 'build:': null, __default: APPROVED });
    assert.ok(result.stoppedAt, 'a null build result must stop the workflow');
    assert.equal(result.verdict, null);
  });

  it('agent throw is retried once, then the run continues', async () => {
    let verifyAttempts = 0;
    const { result, calls } = await runWorkflow(
      { feature: 'f', phases: [{ id: 'p1', name: 'A' }] },
      { 'build': COMPLETE, 'review': APPROVED, __default: APPROVED,
        'verify': () => { if (++verifyAttempts === 1) throw new Error('schema wrapper flake'); return VERDICT; } });
    assert.deepEqual(calls, ['build:p1', 'review:p1', 'verify', 'verify:retry']);
    assert.equal(result.verdict.status, 'PASS');
  });

  it('agent that throws twice degrades to null instead of killing the run', async () => {
    const { result } = await runWorkflow(
      { feature: 'f', phases: [{ id: 'p1', name: 'A' }] },
      { 'build': COMPLETE, 'review': APPROVED, __default: APPROVED,
        'verify': () => { throw new Error('schema wrapper flake'); } });
    assert.equal(result.stoppedAt, null);
    assert.equal(result.verdict, null, 'verify degrades to a null verdict, not a crash');
    assert.equal(result.completed.length, 1, 'built phases are still reported');
  });

  it('blocking findings stay unresolved when the re-review produces no result', async () => {
    const { result } = await runWorkflow(
      { feature: 'f', phases: [{ id: 'p1', name: 'A' }] },
      { 'build:': COMPLETE, 'review:': NEEDS, 'fix:': COMPLETE, 'verify': VERDICT, __default: APPROVED,
        'rereview:': () => { throw new Error('schema wrapper flake'); } });
    assert.equal(result.completed[0].fixApplied, true);
    assert.equal(result.completed[0].unresolved.length, 1, 'unconfirmed fixes must surface as unresolved');
    assert.equal(result.completed[0].unresolved[0].severity, 'high');
  });

  it('APPROVED review that still lists critical findings triggers the fix round', async () => {
    const CONTRADICTORY = { feature: 'f', status: 'APPROVED',
      findings: [{ severity: 'critical', file: 'x.js:1', description: 'real bug' }] };
    const { result, calls } = await runWorkflow(
      { feature: 'f', phases: [{ id: 'p1', name: 'A' }] },
      { 'build:': COMPLETE, 'review:': CONTRADICTORY, 'fix:': COMPLETE, 'rereview:': APPROVED, 'verify': VERDICT, __default: APPROVED });
    assert.deepEqual(calls, ['build:p1', 'review:p1', 'fix:p1', 'rereview:p1', 'verify']);
    assert.equal(result.completed[0].fixApplied, true, 'findings must outrank a contradictory verdict');
  });

  it('a dead reviewer surfaces as a phase concern, not a clean phase', async () => {
    const { result } = await runWorkflow(
      { feature: 'f', phases: [{ id: 'p1', name: 'A' }] },
      { 'build:': COMPLETE, 'verify': VERDICT, __default: APPROVED,
        'review:': () => { throw new Error('schema wrapper flake'); } });
    assert.equal(result.completed[0].reviewStatus, 'SKIPPED');
    assert.ok(result.completed[0].concerns.some((c) => /review never ran/.test(c)),
      'a skipped review must be surfaced in concerns');
  });

  it('throws when args.feature is missing', async () => {
    await assert.rejects(() => runWorkflow({ phases: [] }, { __default: APPROVED }), /feature is required/);
  });
});

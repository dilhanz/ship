/**
 * Fix-loop reduction (v5.29.0).
 *
 * Two weeks of rpfs go runs (32 features, 89 verifier runs) spent more on
 * re-verifications than on first verifications: 58 re-verify runs against 31
 * first ones. The fix rounds behind them had causes the spine could prevent:
 *
 * 1. A medium the phase reviewer had already reproduced was only `recorded`,
 *    so the verifier re-found it, failed, and a whole fix round plus a full
 *    re-verify cleared what an in-phase fix round would have.
 * 2. Fixes repaired one call site of a defect class per round — one feature
 *    fixed last-writer-wins saves one method at a time through five verifies.
 * 3. Trial merges failed on rows both sides appended to a shared file, each
 *    one a fix round.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const wf = () => readSrc('ship/workflows/go.workflow.js');

// Same dry-run harness as tests/review-gate-handoff.test.js.
function runWorkflow(args, scenario) {
  const src = wf().replace(/^export const meta = \{[\s\S]*?\n\}\n/m, '');
  const calls = [];
  const prompts = {};
  const agent = async (prompt, opts = {}) => {
    const label = opts.label || '';
    calls.push(label);
    prompts[label] = prompt;
    for (const k of Object.keys(scenario)) {
      if (k !== '__default' && label.startsWith(k)) {
        const v = typeof scenario[k] === 'function' ? scenario[k](label) : scenario[k];
        if (v instanceof Error) throw v;
        return v;
      }
    }
    return scenario.__default;
  };
  const noop = () => {};
  const parallel = async (thunks) => Promise.all(thunks.map((t) => t()));
  const pipeline = async () => { throw new Error('pipeline not expected'); };
  const budget = { total: null, spent: () => 0, remaining: () => Infinity };
  const fn = new Function('args', 'phase', 'log', 'parallel', 'pipeline', 'agent', 'budget',
    `return (async () => { ${src}\n })()`);
  return fn(args, noop, noop, parallel, pipeline, agent, budget).then((result) => ({ result, calls, prompts }));
}

const COMPLETE = { feature: 'f', status: 'COMPLETE', tasks_completed: 1, tasks_total: 1, commits: ['abc1234'] };
const FIX = { feature: 'f', status: 'COMPLETE', tasks_completed: 1, tasks_total: 1, commits: ['fix1234'] };
const VERDICT = { feature: 'f', status: 'PASS', criteria_total: 1, criteria_passed: 1 };
const evidence = { verify_runs: [{ command: 'npm test', verdict: 'pass', exit_code: 0 }], files_reviewed: ['x.js'] };
const ONE_PHASE = { feature: 'f', phases: [{ id: 'p1', name: 'A' }] };

const REPRODUCED = {
  severity: 'medium', file: 'svc.cs:40', description: 'reopen racing a save is reverted',
  reproduced: true, pattern: 'save writes the stale copy back with an unconditional Update',
  sites: ['svc.cs:40', 'svc.cs:88', 'assign.cs:12'],
};
const UNREPRODUCED = { severity: 'medium', file: 'y.js:9', description: 'draft leaks across tasks' };
const LOW = { severity: 'low', file: 'z.js:3', description: 'misleading name' };

const clean = { feature: 'f', status: 'APPROVED', findings: [], ...evidence };

// ---------------------------------------------------------------------------
// 1 — a reproduced medium gates the phase
// ---------------------------------------------------------------------------

describe('fix loop — a reproduced medium gates the phase', () => {
  it('runs the fix round and the re-review for a reproduced medium, even under APPROVED', async () => {
    const review = { feature: 'f', status: 'APPROVED', findings: [REPRODUCED], ...evidence };
    const { calls, result } = await runWorkflow(ONE_PHASE, {
      build: COMPLETE, review, fix: FIX, rereview: clean, verify: VERDICT,
    });
    assert.ok(calls.includes('fix:p1'), `fix round must run, calls: ${calls.join(', ')}`);
    assert.ok(calls.includes('rereview:p1'));
    const p = result.completed[0];
    assert.equal(p.fixApplied, true);
    assert.deepEqual(p.recorded, [], 'a gating medium is not also a recorded target');
    assert.deepEqual(p.unresolved, []);
  });

  it('an unreproduced medium does not gate — it travels to the verifier as before', async () => {
    const review = { feature: 'f', status: 'APPROVED', findings: [UNREPRODUCED, LOW], ...evidence };
    const { calls, result, prompts } = await runWorkflow(ONE_PHASE, {
      build: COMPLETE, review, verify: VERDICT,
    });
    assert.ok(!calls.includes('fix:p1'), 'no fix round for an unreproduced medium');
    assert.equal(result.completed[0].recorded.length, 2);
    assert.match(prompts.verify, /\[medium\] phase p1 — y\.js:9: draft leaks across tasks/);
  });

  it('reproduced: false and a reproduced low do not gate', async () => {
    const review = {
      feature: 'f', status: 'APPROVED', ...evidence,
      findings: [{ ...UNREPRODUCED, reproduced: false }, { ...LOW, reproduced: true }],
    };
    const { calls } = await runWorkflow(ONE_PHASE, { build: COMPLETE, review, verify: VERDICT });
    assert.ok(!calls.includes('fix:p1'));
  });

  it('a reproduced medium that survives the re-review is carried as an unresolved mandatory target', async () => {
    const review = { feature: 'f', status: 'NEEDS_FIXES', findings: [REPRODUCED], ...evidence };
    const rereview = { feature: 'f', status: 'NEEDS_FIXES', findings: [{ ...REPRODUCED, sites: ['assign.cs:12'] }], ...evidence };
    const { result, prompts } = await runWorkflow(ONE_PHASE, {
      build: COMPLETE, review, fix: FIX, rereview, verify: VERDICT,
    });
    assert.equal(result.completed[0].unresolved.length, 1);
    assert.match(prompts.verify, /## Unresolved Review Findings — mandatory targets/);
    assert.match(prompts.verify, /\[medium, reproduced\] phase p1 — svc\.cs:40: reopen racing a save is reverted/);
    assert.match(prompts.verify, /Sites: assign\.cs:12\./, 'the missed site must reach the verifier');
  });

  it('a medium the re-reviewer did not reproduce again drops back to a located target', async () => {
    const review = { feature: 'f', status: 'NEEDS_FIXES', findings: [REPRODUCED], ...evidence };
    const { reproduced, ...still } = REPRODUCED;
    const rereview = { feature: 'f', status: 'APPROVED', findings: [still], ...evidence };
    const { result } = await runWorkflow(ONE_PHASE, {
      build: COMPLETE, review, fix: FIX, rereview, verify: VERDICT,
    });
    assert.deepEqual(result.completed[0].unresolved, []);
    assert.equal(result.completed[0].recorded.length, 1);
  });
});

// ---------------------------------------------------------------------------
// 2 — fixes sweep the defect class
// ---------------------------------------------------------------------------

describe('fix loop — fixes cover the defect class, not one site', () => {
  it('the fix prompt carries the pattern, every site, and the sweep rule', async () => {
    const review = { feature: 'f', status: 'NEEDS_FIXES', findings: [REPRODUCED], ...evidence };
    const { prompts } = await runWorkflow(ONE_PHASE, {
      build: COMPLETE, review, fix: FIX, rereview: clean, verify: VERDICT,
    });
    const p = prompts['fix:p1'];
    assert.match(p, /Pattern: save writes the stale copy back/);
    assert.match(p, /Sites: svc\.cs:40, svc\.cs:88, assign\.cs:12\./);
    assert.match(p, /Fix the defect class, not the instance/);
    assert.match(p, /cover each one with a test/);
  });
});

// ---------------------------------------------------------------------------
// 3 — main is synced before the verifier runs
// ---------------------------------------------------------------------------

describe('fix loop — sync with main before verify', () => {
  it('absent syncMain keeps the previous behavior: no sync agent', async () => {
    const { calls, result } = await runWorkflow(ONE_PHASE, { build: COMPLETE, review: clean, verify: VERDICT });
    assert.ok(!calls.some((c) => c.startsWith('sync')));
    assert.equal(result.sync, null);
  });

  it('syncMain: true runs one sync builder after the build and before the verifier', async () => {
    const SYNC = { outcome: 'merged', target: 'origin/main', commit: 'm3rge01', conflicted_files: ['COVERAGE.md'], notes: null };
    const { calls, result } = await runWorkflow({ ...ONE_PHASE, syncMain: true }, {
      build: COMPLETE, review: clean, sync: SYNC, verify: VERDICT,
    });
    const s = calls.indexOf('sync:main');
    assert.ok(s > calls.indexOf('review:p1') && s < calls.indexOf('verify'), calls.join(', '));
    assert.equal(calls.filter((c) => c.startsWith('sync')).length, 1);
    assert.deepEqual(result.sync, SYNC);
  });

  it('accepts the string form the go skill may hand-build', async () => {
    const { calls } = await runWorkflow({ ...ONE_PHASE, syncMain: 'true' }, {
      build: COMPLETE, review: clean, sync: { outcome: 'up-to-date' }, verify: VERDICT,
    });
    assert.ok(calls.includes('sync:main'));
  });

  it('a verify-only run (no pending phases) still syncs', async () => {
    const { calls } = await runWorkflow({ feature: 'f', phases: [], syncMain: true }, {
      sync: { outcome: 'up-to-date' }, verify: VERDICT,
    });
    assert.deepEqual(calls, ['sync:main', 'verify']);
  });

  it('a stopped build never syncs', async () => {
    const { calls } = await runWorkflow({ ...ONE_PHASE, syncMain: true }, {
      build: { ...COMPLETE, status: 'CHECKPOINT', stopped_at: '1', reason: 'r' },
    });
    assert.ok(!calls.includes('sync:main'));
  });

  it('a sync that dies twice does not stop verification', async () => {
    const { calls, result } = await runWorkflow({ ...ONE_PHASE, syncMain: true }, {
      build: COMPLETE, review: clean, sync: new Error('boom'), verify: VERDICT,
    });
    assert.ok(calls.includes('verify'));
    assert.equal(result.sync, null);
    assert.equal(result.verdict.status, 'PASS');
  });
});

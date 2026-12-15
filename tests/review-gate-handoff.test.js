/**
 * Review-gate handoff invariants, run against the go workflow with a stub
 * agent.
 *
 * 1. Medium/low findings are recorded and handed to the verifier.
 * 2. The re-review's evidence is checked and kept, so a re-review that ran
 *    nothing and read nothing confirms no fix.
 * 3. The no-commits diff-range fallback never asks for a bare `git diff HEAD`,
 *    which is empty on a committed phase.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const wf = () => readSrc('ship/workflows/go.workflow.js');

// Same dry-run harness as tests/rearchitecture-v4.test.js.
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
        return typeof scenario[k] === 'function' ? scenario[k](label) : scenario[k];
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
const HIGH = { severity: 'high', file: 'x.js:1', description: 'real bug' };
const MEDIUM = { severity: 'medium', file: 'y.js:9', description: 'draft leaks across tasks' };
const LOW = { severity: 'low', file: 'z.js:3', description: 'misleading name' };
const ONE_PHASE = { feature: 'f', phases: [{ id: 'p1', name: 'A' }] };

// ---------------------------------------------------------------------------
// 1 — recorded (medium/low) findings reach the verifier
// ---------------------------------------------------------------------------

describe('handoff — recorded findings reach the verifier', () => {
  it('the workflow carries medium/low findings as a located-targets block', async () => {
    const review = { feature: 'f', status: 'APPROVED', findings: [MEDIUM, LOW], ...evidence };
    const { result, prompts } = await runWorkflow(ONE_PHASE,
      { 'build:': COMPLETE, 'review:': review, verify: VERDICT, __default: review });
    assert.deepEqual(result.completed[0].recorded.map((f) => f.severity), ['medium', 'low']);
    assert.deepEqual(result.completed[0].unresolved, [], 'medium/low never become unresolved');
    assert.match(prompts.verify, /## Recorded Review Findings — located targets/);
    assert.match(prompts.verify, /\[medium\] phase p1 — y\.js:9: draft leaks across tasks/);
    assert.match(prompts.verify, /\[low\] phase p1 — z\.js:3/);
    assert.ok(!/## Unresolved Review Findings/.test(prompts.verify),
      'no unresolved block when nothing critical/high survived');
  });

  it('a clean review adds no block at all — the prompt is unchanged', async () => {
    const clean = { feature: 'f', status: 'APPROVED', findings: [], ...evidence };
    const { prompts } = await runWorkflow(ONE_PHASE,
      { 'build:': COMPLETE, 'review:': clean, verify: VERDICT, __default: clean });
    assert.ok(!/Recorded Review Findings/.test(prompts.verify));
    assert.ok(!/Unresolved Review Findings/.test(prompts.verify));
  });

  it('medium/low raised by a substantiated re-review are recorded too', async () => {
    const review = { feature: 'f', status: 'NEEDS_FIXES', findings: [HIGH], ...evidence };
    const rereview = { feature: 'f', status: 'APPROVED', findings: [{ ...MEDIUM, new_issue: true }], ...evidence };
    const { result, prompts } = await runWorkflow(ONE_PHASE,
      { 'build:': COMPLETE, 'review:': review, 'fix:': FIX, 'rereview:': rereview, verify: VERDICT, __default: review });
    assert.equal(result.completed[0].unresolved.length, 0, 'the high was confirmed fixed');
    assert.deepEqual(result.completed[0].recorded, [{ ...MEDIUM, new_issue: true }]);
    assert.match(prompts.verify, /Recorded Review Findings/);
  });

  it('the gate-skip entry carries the new keys as empty collections', async () => {
    const { result } = await runWorkflow({ ...ONE_PHASE, quick: true },
      { 'build:': COMPLETE, verify: VERDICT, __default: VERDICT });
    const e = result.completed[0];
    for (const key of ['recorded', 'rereviewFindings', 'rereviewVerifyRuns', 'rereviewFilesReviewed']) {
      assert.deepEqual(e[key], [], `${key} must be an empty array on a --quick skip`);
    }
    assert.equal(e.rereviewStatus, null);
  });
});

// ---------------------------------------------------------------------------
// 2 — the re-review's evidence is checked and kept
// ---------------------------------------------------------------------------

describe('handoff — re-review evidence', () => {
  it('an unsubstantiated re-review keeps every blocking finding unresolved', async () => {
    const review = { feature: 'f', status: 'NEEDS_FIXES', findings: [HIGH], ...evidence };
    const stamp = { feature: 'f', status: 'APPROVED', findings: [], verify_runs: [], files_reviewed: [] };
    const { result } = await runWorkflow(ONE_PHASE,
      { 'build:': COMPLETE, 'review:': review, 'fix:': FIX, 'rereview:': stamp, verify: VERDICT, __default: review });
    const e = result.completed[0];
    assert.equal(e.fixApplied, true, 'the fix round did land commits');
    assert.deepEqual(e.unresolved, [HIGH], 'a rubber-stamp re-review confirms nothing');
    assert.deepEqual(e.introducedByFix, []);
    assert.ok(e.concerns.some((c) => /re-review re-ran no verify commands and reviewed no files/.test(c)));
    assert.equal(e.rereviewStatus, 'APPROVED');
    assert.deepEqual(e.rereviewVerifyRuns, []);
  });

  it('a substantiated re-review still clears the findings and is kept as its own record', async () => {
    const review = { feature: 'f', status: 'NEEDS_FIXES', findings: [HIGH], ...evidence };
    const rereview = { feature: 'f', status: 'APPROVED', findings: [], ...evidence };
    const { result } = await runWorkflow(ONE_PHASE,
      { 'build:': COMPLETE, 'review:': review, 'fix:': FIX, 'rereview:': rereview, verify: VERDICT, __default: review });
    const e = result.completed[0];
    assert.deepEqual(e.unresolved, []);
    assert.equal(e.rereviewStatus, 'APPROVED');
    assert.deepEqual(e.rereviewVerifyRuns, evidence.verify_runs);
    assert.deepEqual(e.rereviewFilesReviewed, ['x.js']);
    assert.ok(!e.concerns.some((c) => /re-review re-ran no/.test(c)));
  });

  it('new_issue findings from a substantiated re-review are still labelled', async () => {
    const review = { feature: 'f', status: 'NEEDS_FIXES', findings: [HIGH], ...evidence };
    const NEW = { severity: 'critical', file: 'w.js:2', description: 'fix broke it', new_issue: true };
    const rereview = { feature: 'f', status: 'NEEDS_FIXES', findings: [NEW], ...evidence };
    const { result } = await runWorkflow(ONE_PHASE,
      { 'build:': COMPLETE, 'review:': review, 'fix:': FIX, 'rereview:': rereview, verify: VERDICT, __default: review });
    assert.deepEqual(result.completed[0].introducedByFix, [NEW]);
    assert.deepEqual(result.completed[0].unresolved, [NEW]);
  });
});

// ---------------------------------------------------------------------------
// 3 — the no-commits diff-range fallback is correct
// ---------------------------------------------------------------------------

describe('handoff — diff range', () => {
  it('the no-commits fallback never asks for a bare git diff HEAD', () => {
    const m = wf().match(/const rangeInstruction = \(range\) => range[\s\S]*?\n\nconst reviewPrompt/);
    assert.ok(m, 'rangeInstruction not found');
    const fn = new Function(`${m[0].replace(/\n\nconst reviewPrompt$/, '')}\nreturn rangeInstruction(null)`);
    const text = fn();
    assert.ok(!/review the uncommitted working-tree changes via `git diff HEAD`/.test(text));
    assert.match(text, /commit="\.\.\."/, 'derive from PLAN.md commit attributes first');
    assert.match(text, /git merge-base HEAD main/, 'uncommitted work diffs against the merge-base');
  });
});

// ---------------------------------------------------------------------------
// 4 — release bookkeeping
// ---------------------------------------------------------------------------

describe('handoff — release', () => {
  it('the three version files agree and the changelog has the section', () => {
    const v = readSrc('ship/VERSION').trim();
    assert.equal(JSON.parse(readSrc('package.json')).version, v);
    assert.equal(JSON.parse(readSrc('.claude-plugin/plugin.json')).version, v);
    assert.ok(readSrc('CHANGELOG.md').includes(`## ${v}`), `CHANGELOG must carry a ## ${v} section`);
  });
});

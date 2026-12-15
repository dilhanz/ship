/**
 * Shared harness for the go.workflow.js tests.
 *
 * `run` executes the workflow script the way the engine does, with a stub
 * `agent()` that records every call and answers from a label-keyed resolver.
 * SCENARIOS are phases without task lists, so they drive the one-builder-per-
 * phase path the workflow takes when a phase carries no task list.
 */

const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');
const WORKFLOW = path.join(repoRoot, 'ship', 'workflows', 'go.workflow.js');

// Mirror the engine: run the script body in an async fn with the globals
// injected. `resolve(label, prompt)` returns the agent's result, or a function
// that is called instead (so a scenario can throw).
async function run(src, args, resolve) {
  const body = src.replace(/^export const meta/m, 'const meta');
  const calls = [];
  const agent = async (prompt, opts = {}) => {
    const label = opts.label || '';
    calls.push({ label, agentType: opts.agentType || null, prompt, model: opts.model });
    const out = resolve(label, prompt);
    if (typeof out === 'function') return out();
    return out;
  };
  const phase = () => {};
  const log = () => {};
  const parallel = async (thunks) => Promise.all(thunks.map((t) => t()));
  const pipeline = async () => { throw new Error('pipeline not expected'); };
  const budget = { total: null, spent: () => 0, remaining: () => Infinity };
  const fn = new Function('args', 'phase', 'log', 'parallel', 'pipeline', 'agent', 'budget',
    `return (async () => { ${body}\n })()`);
  const result = await fn(args, phase, log, parallel, pipeline, agent, budget);
  return { result, calls };
}

async function collect(src, args, resolve) {
  const { calls } = await run(src, args, resolve);
  return calls.map(({ label, agentType, prompt }) => ({ label, agentType, prompt }));
}

const FEATURE = 'demo';
const GENERIC = () => { throw new Error('agent({schema}): subagent completed without calling StructuredOutput'); };
const complete = (done, total, commits) => ({
  feature: FEATURE, status: 'COMPLETE', tasks_completed: done, tasks_total: total, commits,
});
const partial = (done, total, commits) => ({
  feature: FEATURE, status: 'PARTIAL', tasks_completed: done, tasks_total: total, commits,
});
const probe = (done, pending, clean, commits = []) => ({
  tasks_done: done, tasks_pending: pending, tasks_total: done + pending, commits, working_tree_clean: clean,
});
const APPROVED = { feature: FEATURE, status: 'APPROVED', findings: [], verify_runs: [{ command: 'npm test', verdict: 'pass' }], files_reviewed: ['a.js'] };
const PASS = { feature: FEATURE, status: 'PASS', criteria_total: 2, criteria_passed: 2 };
const CRITICAL = { severity: 'critical', file: 'a.js', description: 'null deref', recommendation: 'guard it', pattern: 'unguarded deref', sites: ['a.js:3', 'a.js:9'] };
const MEDIUM = { severity: 'medium', file: 'b.js', description: 'off by one' };

const ONE = [{ id: '1', name: 'one' }];
const TWO = [{ id: '1', name: 'one' }, { id: '2', name: 'two' }];

// Each scenario: base args and a label-keyed resolver.
const SCENARIOS = [
  {
    name: 'complete-approved-pass',
    args: { phases: ONE },
    resolve: (label) => {
      if (label === 'build:1') return complete(2, 2, ['aaa1111', 'bbb2222']);
      if (label === 'review:1') return APPROVED;
      if (label === 'verify') return PASS;
      return null;
    },
  },
  {
    name: 'partial-continuation',
    args: { phases: ONE, keyFileContext: 'ctx: src/a.js' },
    resolve: (label) => {
      if (label === 'build:1') return partial(1, 3, ['aaa1111']);
      if (label === 'build:1:cont1') return complete(2, 3, ['bbb2222', 'ccc3333']);
      if (label === 'review:1') return APPROVED;
      if (label === 'verify') return PASS;
      return null;
    },
  },
  {
    name: 'dead-builder-probe-dirty-salvage',
    args: { phases: ONE },
    resolve: (label) => {
      if (label === 'build:1') return null;
      if (label === 'progress:1') return probe(2, 2, true, ['aaa1111', 'bbb2222']);
      if (label === 'build:1:cont1') return null;
      if (label === 'progress:1:cont1') return probe(2, 2, false, ['aaa1111', 'bbb2222']);
      if (label === 'build:1:cont2') return complete(2, 4, ['ccc3333', 'ddd4444']);
      if (label === 'review:1') return APPROVED;
      if (label === 'verify') return PASS;
      return null;
    },
  },
  {
    name: 'critical-fix-rereview',
    args: { phases: TWO },
    resolve: (label) => {
      if (label === 'build:1') return complete(1, 1, ['aaa1111']);
      if (label === 'review:1') return { ...APPROVED, status: 'NEEDS_FIXES', findings: [CRITICAL, MEDIUM] };
      if (label === 'fix:1') return complete(1, 1, ['fff1111']);
      if (label === 'rereview:1') return APPROVED;
      if (label === 'build:2') return complete(1, 1, []);
      if (label === 'review:2') return APPROVED;
      if (label === 'verify') return PASS;
      return null;
    },
  },
  {
    name: 'flat-all-phase',
    args: { phases: [{ id: 'all', name: 'all' }] },
    resolve: (label) => {
      if (label === 'build:all') return complete(3, 3, ['aaa1111']);
      if (label === 'review:all') return APPROVED;
      if (label === 'verify') return PASS;
      return null;
    },
  },
  {
    name: 'sync-main',
    args: { phases: ONE, syncMain: true },
    resolve: (label) => {
      if (label === 'build:1') return complete(1, 1, ['aaa1111']);
      if (label === 'review:1') return APPROVED;
      if (label === 'sync:main') return { outcome: 'merged', target: 'main', commit: 'mmm1111', conflicted_files: [], notes: null };
      if (label === 'verify') return PASS;
      return null;
    },
  },
  {
    name: 'verifier-dies-canary',
    args: { phases: ONE },
    resolve: (label) => {
      if (label === 'build:1') return complete(1, 1, ['aaa1111']);
      if (label === 'review:1') return APPROVED;
      if (label === 'verify' || label === 'verify:retry') return GENERIC;
      if (label === 'canary:verify') return GENERIC;
      return null;
    },
  },
];

const shapeToday = (args) => ({ feature: FEATURE, ...args });

module.exports = { run, collect, SCENARIOS, shapeToday, WORKFLOW, FEATURE };

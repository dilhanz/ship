/**
 * ship/record.cjs — the writes that follow a go workflow result, and the
 * headless OUTCOME.json.
 *
 * Every test runs the helper against a throwaway feature directory and reads
 * back what it wrote. The last block feeds it a result produced by the real
 * workflow script, so the two cannot drift apart on field names.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const record = require(path.join(ROOT, 'ship', 'record.cjs'));
const { parsePlan } = require(path.join(ROOT, 'ship', 'plan-parse.cjs'));
const { listPendingTasks } = require(path.join(ROOT, 'ship', 'plan-tasks.cjs'));
const { run: runWorkflow, WORKFLOW } = require('./helpers/go-harness.js');

const CONTEXT = '---\nfeature: "feat"\nstatus: building\ncreated: "2026-01-01"\n---\n\n## Problem\n\nstatus: not this line\n';
const PLAN = [
  '# Plan',
  '',
  '<phase id="1" name="Core" status="pending">',
  '',
  '<task id="1" status="done" commit="aaa1111">',
  '  <name>First</name>',
  '  <files>a.js</files>',
  '  <action>Do it</action>',
  '  <verify>npm test</verify>',
  '</task>',
  '',
  '</phase>',
  '',
  '<phase id="2" name="Edges">',
  '',
  '<task id="2" status="done" commit="bbb2222">',
  '  <name>Second</name>',
  '  <files>b.js</files>',
  '  <action>Do it</action>',
  '  <verify>npm test</verify>',
  '</task>',
  '',
  '</phase>',
  '',
].join('\n');
const VERIFY = '# Verification Report — feat\n\n**Feature:** feat\n**Overall Status:** PASS\n\n## Stage 1\n';

const phase = (over) => ({
  phaseId: '1', phaseName: 'Core', tasksCompleted: 1, tasksTotal: 1, builderRounds: 1, commits: ['aaa1111'],
  concerns: [], reviewStatus: 'APPROVED', findings: [],
  verifyRuns: [{ command: 'npm test', verdict: 'pass' }], filesReviewed: ['a.js'],
  fixApplied: false, unresolved: [], introducedByFix: [],
  rereviewStatus: null, rereviewFindings: [], rereviewVerifyRuns: [], rereviewFilesReviewed: [],
  recorded: [], builderEvidence: [],
  ...over,
});
const PASS = { feature: 'feat', status: 'PASS', criteria_total: 2, criteria_passed: 2 };
const result = (over) => ({ feature: 'feat', stoppedAt: null, completed: [], verdict: null, salvageEvents: [], sync: null, ...over });

let tmp;
let dir;
const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
const status = () => read('CONTEXT.md').match(/^status: (.+)$/m)[1];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-record-'));
  dir = path.join(tmp, '.planning', 'features', 'feat');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'CONTEXT.md'), CONTEXT);
  fs.writeFileSync(path.join(dir, 'PLAN.md'), PLAN);
  fs.writeFileSync(path.join(dir, 'VERIFY.md'), VERIFY);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('record reconcile — a passing run', () => {
  it('marks the completed phases, writes REVIEW.md, clears the scratch and sets done', () => {
    fs.mkdirSync(path.join(dir, '.review-scratch', 'briefs'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.review-scratch', 'verify.json'), '{}');
    const r = record.reconcile('feat', result({
      completed: [phase(), phase({ phaseId: '2', phaseName: 'Edges', builderRounds: 3 })],
      verdict: PASS,
      sync: { outcome: 'merged', target: 'main', commit: 'mmm1111' },
    }), { cwd: tmp });

    assert.equal(r.ok, true);
    assert.equal(r.state, 'pass');
    assert.equal(r.status, 'done');
    assert.equal(r.headlessOutcome, 'done');
    assert.equal(status(), 'done');
    assert.match(read('CONTEXT.md'), /status: not this line/, 'only the frontmatter status changes');

    const phases = parsePlan(read('PLAN.md')).phases;
    assert.deepEqual(phases.map((p) => p.attrs.status), ['done', 'done']);
    assert.deepEqual(r.phasesMarked, ['1', '2']);
    assert.equal(r.phasesBuilt, 2);
    assert.deepEqual(r.criteria, { passed: 2, total: 2 });
    assert.deepEqual(r.builderRounds, [{ phase: '2', rounds: 3 }]);
    assert.equal(r.sync.outcome, 'merged');

    const review = read('REVIEW.md');
    assert.match(review, /^## Phase 1 — Core \(round 1\)\nStatus: APPROVED\nVerify: 1 re-run — 1 pass, 0 fail, 0 not runnable\nReviewed: 1 file\(s\)$/m);
    assert.match(review, /^## Phase 2 — Edges \(round 1\)$/m);
    assert.equal(fs.existsSync(path.join(dir, '.review-scratch')), false);
  });

  it('labels each finding by what the fix round did with it', () => {
    const critical = { severity: 'critical', file: 'a.js', description: 'null deref', sites: ['a.js:3', 'a.js:9'] };
    const survivor = { severity: 'high', file: 'b.js', description: 'race' };
    const medium = { severity: 'medium', file: 'c.js', description: 'off by one' };
    const reproduced = { severity: 'medium', file: 'd.js', description: 'bad date', reproduced: true };
    const fresh = { severity: 'high', file: 'e.js', description: 'fix broke e', new_issue: true };
    record.reconcile('feat', result({
      completed: [phase({
        reviewStatus: 'NEEDS_FIXES', findings: [critical, survivor, medium, reproduced], fixApplied: true,
        unresolved: [survivor, fresh], introducedByFix: [fresh],
        rereviewStatus: 'NEEDS_FIXES', rereviewFindings: [survivor, fresh, { severity: 'low', file: 'f.js', description: 'nit' }],
        rereviewVerifyRuns: [{ command: 'npm test', verdict: 'fail' }, { command: 'x', verdict: 'not_runnable' }],
        rereviewFilesReviewed: ['a.js', 'b.js'],
        builderEvidence: [{ task_id: '1', command: 'npm test', exit_code: 0 }, { task_id: '2', command: 'npm run lint', exit_code: 1 }],
      })],
      verdict: PASS,
    }), { cwd: tmp });

    const review = read('REVIEW.md');
    assert.ok(review.includes('- [critical] a.js: null deref — sites: a.js:3, a.js:9 — fixed in fix round'));
    assert.ok(review.includes('- [high] b.js: race — unresolved'));
    assert.ok(review.includes('- [medium] c.js: off by one — recorded'));
    assert.ok(review.includes('- [medium] d.js: bad date (reproduced) — fixed in fix round'));
    assert.ok(review.includes('Builder evidence: 2 task(s) — 1 exit 0, 1 non-zero'));
    const round2 = review.slice(review.indexOf('(round 2)'));
    assert.ok(round2.includes('Status: NEEDS_FIXES\nVerify: 2 re-run — 0 pass, 1 fail, 1 not runnable\nReviewed: 2 file(s)'));
    assert.ok(round2.includes('- [high] e.js: fix broke e — new (round 2)'));
    assert.ok(round2.includes('- [high] b.js: race — unresolved'));
    assert.ok(round2.includes('- [low] f.js: nit — recorded'));
  });

  it('records a --quick skip distinctly from a review that failed to run', () => {
    const r = record.reconcile('feat', result({
      completed: [
        phase({ reviewStatus: record.QUICK_SKIP, verifyRuns: [], filesReviewed: [] }),
        phase({ phaseId: '2', phaseName: 'Edges', reviewStatus: 'SKIPPED', verifyRuns: [], filesReviewed: [], concerns: ['phase 2 review never ran'] }),
      ],
      verdict: PASS,
    }), { cwd: tmp });
    const review = read('REVIEW.md');
    assert.ok(review.includes('Status: SKIPPED (--quick)\nReview skipped by --quick — no reviewer ran by design.'));
    assert.ok(review.includes('## Phase 2 — Edges (round 1)\nStatus: SKIPPED\nVerify: 0 re-run'));
    assert.deepEqual(r.quickSkipped, ['1']);
    assert.deepEqual(r.unsubstantiated, ['2'], 'a quick skip is not an unsubstantiated verdict');
    assert.deepEqual(r.concerns, [{ phase: '2', concern: 'phase 2 review never ran' }]);
  });

  it('a second call for the same result writes nothing more', () => {
    const res = result({ completed: [phase()], verdict: PASS });
    record.reconcile('feat', res, { cwd: tmp });
    const before = read('REVIEW.md');
    const again = record.reconcile('feat', res, { cwd: tmp });
    assert.equal(again.repeated, true);
    assert.equal(read('REVIEW.md'), before);

    record.reconcile('feat', result({ completed: [phase({ phaseId: 'all', phaseName: 'all' })], verdict: PASS }), { cwd: tmp });
    assert.match(read('REVIEW.md'), /## Phase all — all \(round 1\)/, 'a different result still appends');
    assert.ok(read('REVIEW.md').startsWith(before.trimEnd()));
  });
});

describe('record reconcile — verdicts that are not a pass', () => {
  const downgraded = {
    feature: 'feat', status: 'FAIL', criteria_total: 2, criteria_passed: 2,
    criteria_verdicts: [{ criterion: 'a', verdict: 'PASS' }, { criterion: 'b', verdict: 'PASS' }],
    downgraded_from: 'PASS', downgrade_reason: '1 open bug(s), 1 failed checklist item(s) reported under a PASS verdict',
    bugs: [
      { severity: 'high', description: 'save drops the year', file: 'src/date.js', evidence: 'node t.js prints 3 Mar', pattern: 'year-less date', sites: ['src/date.js:10', 'src/list.js:44'] },
      { severity: 'low', description: 'typo', file: 'README.md' },
    ],
    checklist: [
      { item: 'Migrations are reversible', source: 'repo', verdict: 'FAIL', evidence: 'down() is empty' },
      { item: 'No debug output', source: 'generic', verdict: 'PASS', evidence: 'grep clean' },
    ],
    trial_merge: { outcome: 'PASS' },
  };

  it('a downgrade rewrites the VERIFY.md status and appends one fix phase', () => {
    const r = record.reconcile('feat', result({
      completed: [phase(), phase({ phaseId: '2', phaseName: 'Edges' })],
      verdict: downgraded,
    }), { cwd: tmp });
    assert.equal(r.state, 'fail');
    assert.equal(r.downgradedFrom, 'PASS');
    assert.equal(status(), 'plan-verified');
    assert.equal(r.failing, 2, 'one bug above low and one failed checklist row');
    assert.equal(r.headlessOutcome, 'verify-fail');
    assert.match(read('VERIFY.md'), /^\*\*Overall Status:\*\* FAIL \(downgraded by go workflow from PASS: 1 open bug\(s\), 1 failed checklist item\(s\) reported under a PASS verdict\)$/m);

    assert.equal(r.fixPhase, 'fix-1');
    assert.deepEqual(r.fixTasks, ['3', '4']);
    const plan = parsePlan(read('PLAN.md'));
    assert.deepEqual(plan.anomalies, []);
    const [bug, row] = plan.tasks.filter((t) => t.phaseId === 'fix-1');
    assert.equal(bug.name, 'Fix: save drops the year');
    assert.equal(bug.files, 'src/date.js, src/list.js');
    assert.match(bug.xml, /year-less date/);
    assert.match(bug.xml, /src\/list\.js:44/);
    assert.match(row.name, /Migrations are reversible/);
    assert.equal(plan.tasks.some((t) => /typo/.test(t.name)), false, 'a low is left open, never a fix task');

    const pending = listPendingTasks({ cwd: tmp, feature: 'feat' });
    assert.deepEqual(pending.phases.map((p) => p.id), ['fix-1'], 'the next run builds exactly the fix phase');
    assert.deepEqual(pending.phases[0].tasks.map((t) => t.id), ['3', '4']);
  });

  it('a repeated downgrade adds no second fix phase, and the next one is fix-2', () => {
    record.reconcile('feat', result({ verdict: downgraded }), { cwd: tmp });
    const again = record.reconcile('feat', result({ verdict: downgraded }), { cwd: tmp });
    assert.equal(again.fixPhase, null);
    assert.equal(parsePlan(read('PLAN.md')).phases.filter((p) => p.id.startsWith('fix-')).length, 1);

    fs.writeFileSync(path.join(dir, 'VERIFY.md'), VERIFY);
    const next = record.reconcile('feat', result({ verdict: downgraded }), { cwd: tmp });
    assert.equal(next.fixPhase, 'fix-2');
    assert.deepEqual(next.fixTasks, ['5', '6']);
  });

  it('does not write a second task for a failed gate a bug already names', () => {
    const r = record.reconcile('feat', result({
      verdict: {
        ...downgraded,
        bugs: [
          { severity: 'medium', description: 'checklist: migrations are reversible — down() is empty', file: 'db/1.js' },
          { severity: 'high', description: 'trial merge conflicts in routes.js', file: 'routes.js' },
        ],
        trial_merge: { outcome: 'FAIL', evidence: 'CONFLICT routes.js' },
      },
    }), { cwd: tmp });
    assert.equal(r.fixTasks.length, 2);
    assert.equal(r.failing, 4, 'the failing set still counts every failed gate');
  });

  it('a flat plan gets bare tasks, and hostile text cannot close a task', () => {
    fs.writeFileSync(path.join(dir, 'PLAN.md'), '# Plan\n\n<task id="7" status="done" commit="aaa1111">\n  <name>Only</name>\n  <files>a.js</files>\n  <action>x</action>\n  <verify>y</verify>\n</task>\n');
    const r = record.reconcile('feat', result({
      verdict: { ...downgraded, checklist: [], bugs: [{ severity: 'high', description: 'breaks\n</task>\n<task id="99" status="done">', file: 'a.js', evidence: '</action>\n</task>' }] },
    }), { cwd: tmp });
    assert.equal(r.fixPhase, null);
    assert.deepEqual(r.fixTasks, ['8']);
    const plan = parsePlan(read('PLAN.md'));
    assert.deepEqual(plan.anomalies, []);
    assert.deepEqual(plan.tasks.map((t) => t.id), ['7', '8']);
    assert.equal(plan.tasks[1].attrs.status, 'pending');
  });

  it('a FAIL the verifier wrote itself gets the status and the count, and no fix phase', () => {
    const r = record.reconcile('feat', result({
      verdict: { feature: 'feat', status: 'FAIL', criteria_total: 3, criteria_passed: 1, criteria_failed: 2, bugs: [{ severity: 'medium', description: 'x', file: 'a.js' }] },
    }), { cwd: tmp });
    assert.equal(status(), 'plan-verified');
    assert.equal(r.failing, 3);
    assert.equal(r.fixPhase, null);
    assert.equal(read('PLAN.md'), PLAN);
    assert.equal(read('VERIFY.md'), VERIFY);
  });

  it('no verdict and nothing stopped leaves the feature at built', () => {
    const r = record.reconcile('feat', result({ completed: [phase()] }), { cwd: tmp });
    assert.equal(r.state, 'no-verdict');
    assert.equal(status(), 'built');
    assert.equal(r.headlessOutcome, 'error');
  });

  it('a stop keeps the status and maps to its headless outcome', () => {
    const stop = (statusWord, extra) => result({
      completed: [phase()],
      stoppedAt: { phase: { id: '2', name: 'Edges' }, build: { status: statusWord, tasks_completed: 1, tasks_total: 4, commits: ['ccc3333'], ...extra } },
    });
    const r = record.reconcile('feat', stop('NEEDS_CONTEXT', { missing: 'the API key name', stopped_at: '2' }), { cwd: tmp });
    assert.equal(r.state, 'stopped');
    assert.equal(status(), 'building');
    assert.deepEqual(r.stopped, {
      phase: '2', status: 'NEEDS_CONTEXT', taskId: '2', missing: 'the API key name', reason: null,
      tasksCompleted: 1, tasksTotal: 4, commits: ['ccc3333'],
    });
    assert.equal(r.headlessOutcome, 'needs-context');
    assert.deepEqual(parsePlan(read('PLAN.md')).phases.map((p) => p.attrs.status), ['done', undefined], 'only the completed phase is marked');

    for (const [word, outcome] of [['EXHAUSTED', 'exhausted'], ['CHECKPOINT', 'checkpoint'], ['INFRASTRUCTURE', 'infrastructure'], ['NO_RESULT', 'error']]) {
      assert.equal(record.reconcile('feat', stop(word), { cwd: tmp }).headlessOutcome, outcome);
    }
  });
});

describe('record reconcile — input it cannot use', () => {
  it('degrades to ok:false and writes nothing', () => {
    for (const [slug, res] of [
      ['../feat', result({ verdict: PASS })],
      ['missing', result({ feature: 'missing', verdict: PASS })],
      ['feat', 'not json'],
      ['feat', { unrelated: true }],
      ['feat', result({ feature: 'other', verdict: PASS })],
    ]) {
      const r = record.reconcile(slug, res, { cwd: tmp });
      assert.equal(r.ok, false);
      assert.equal(typeof r.warning, 'string');
    }
    assert.equal(status(), 'building');
    assert.equal(fs.existsSync(path.join(dir, 'REVIEW.md')), false);
  });
});

describe('record CLI', () => {
  const cli = (args) => {
    const out = execFileSync('node', [path.join(ROOT, 'ship', 'record.cjs'), ...args], { cwd: tmp, encoding: 'utf8' });
    assert.equal(out.trim().split('\n').length, 1, 'one line of JSON');
    return JSON.parse(out);
  };

  it('reconcile reads a task output file that wraps the result, and removes the skill-written copy', () => {
    const file = path.join(dir, record.RESULT_FILE);
    fs.writeFileSync(file, JSON.stringify({ status: 'completed', result: JSON.stringify(result({ completed: [phase()], verdict: PASS })) }));
    const r = cli(['reconcile', 'feat', '--result', file]);
    assert.equal(r.ok, true);
    assert.equal(r.state, 'pass');
    assert.equal(fs.existsSync(file), false);

    assert.equal(cli(['reconcile', 'feat']).ok, false);
    assert.equal(cli(['reconcile', 'feat', '--result', 'nope.json']).ok, false);
    assert.equal(cli(['frobnicate']).ok, false);
    assert.equal(cli([]).ok, false);
  });

  it('outcome writes OUTCOME.json per the headless contract and prints the same object', () => {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: tmp });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: tmp });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: tmp, encoding: 'utf8' }).trim();

    const r = cli(['outcome', 'feat', 'verify-fail', '--detail', 'fix rounds 2/2, failing set 5→3→3']);
    assert.equal(r.ok, true);
    const onDisk = JSON.parse(read('OUTCOME.json'));
    assert.deepEqual(onDisk, r.outcome);
    assert.deepEqual(Object.keys(onDisk), ['schema_version', 'feature', 'outcome', 'status', 'timestamp', 'head', 'detail']);
    assert.equal(onDisk.schema_version, 1);
    assert.equal(onDisk.status, 'building');
    assert.equal(onDisk.head, head);
    assert.match(onDisk.timestamp, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.equal(onDisk.detail, 'fix rounds 2/2, failing set 5→3→3');

    const parked = cli(['outcome', 'feat', 'needs-input', '--detail=2 questions']).outcome;
    assert.equal(parked.questions_file, '.planning/features/feat/QUESTIONS.md');

    assert.deepEqual(cli(['outcome', 'feat', 'clear']), { ok: true, removed: true });
    assert.equal(fs.existsSync(path.join(dir, 'OUTCOME.json')), false);
    assert.deepEqual(cli(['outcome', 'feat', 'clear']), { ok: true, removed: false });
  });

  it('outcome refuses a word outside the vocabulary', () => {
    for (const word of ['finished', 'PASS', undefined]) {
      const r = record.writeOutcome('feat', word, { cwd: tmp });
      assert.equal(r.ok, false);
    }
    assert.equal(fs.existsSync(path.join(dir, 'OUTCOME.json')), false);
    assert.equal(record.OUTCOMES.length, 11);
  });
});

describe('record reconcile — fed by the real workflow', () => {
  const src = fs.readFileSync(WORKFLOW, 'utf8');
  const complete = (commits) => ({ feature: 'feat', status: 'COMPLETE', tasks_completed: 1, tasks_total: 1, commits });
  const approved = { feature: 'feat', status: 'APPROVED', findings: [], verify_runs: [{ command: 'npm test', verdict: 'pass' }], files_reviewed: ['a.js'] };

  it('a downgraded PASS comes out as a FAIL with a fix phase', async () => {
    const { result: res } = await runWorkflow(src, { feature: 'feat', phases: [{ id: '1', name: 'Core' }, { id: '2', name: 'Edges' }] }, (label) => {
      if (label.startsWith('build:')) return complete(['aaa1111']);
      if (label.startsWith('review:')) return approved;
      if (label === 'verify') return { ...PASS, bugs: [{ severity: 'medium', description: 'empty list crashes', file: 'a.js' }] };
      return null;
    });
    const r = record.reconcile('feat', JSON.stringify(res), { cwd: tmp });
    assert.equal(r.ok, true);
    assert.equal(r.state, 'fail');
    assert.equal(r.downgradedFrom, 'PASS');
    assert.equal(r.failing, 1);
    assert.equal(r.fixPhase, 'fix-1');
    assert.deepEqual(r.phasesMarked, ['1', '2']);
    assert.match(read('REVIEW.md'), /## Phase 2 — Edges \(round 1\)\nStatus: APPROVED/);
  });

  it('a --quick run is recorded as skipped by design', async () => {
    const { result: res, calls } = await runWorkflow(src, { feature: 'feat', quick: true, phases: [{ id: '1', name: 'Core' }] }, (label) => {
      if (label.startsWith('build:')) return complete(['aaa1111']);
      if (label === 'verify') return PASS;
      return null;
    });
    assert.equal(calls.some((c) => c.label.startsWith('review:')), false, 'no reviewer runs');
    assert.match(calls.find((c) => c.label === 'verify').prompt, /Verification depth: criteria-only/);
    const r = record.reconcile('feat', res, { cwd: tmp });
    assert.equal(r.state, 'pass');
    assert.deepEqual(r.quickSkipped, ['1']);
    assert.match(read('REVIEW.md'), /Status: SKIPPED \(--quick\)/);
  });

  it('without quick the reviewer runs and verification is full depth', async () => {
    const { calls } = await runWorkflow(src, { feature: 'feat', quick: 'false', phases: [{ id: '1', name: 'Core' }] }, (label) => {
      if (label.startsWith('build:')) return complete(['aaa1111']);
      if (label.startsWith('review:')) return approved;
      if (label === 'verify') return PASS;
      return null;
    });
    assert.equal(calls.some((c) => c.label === 'review:1'), true);
    assert.doesNotMatch(calls.find((c) => c.label === 'verify').prompt, /Verification depth: criteria-only/);
  });
});

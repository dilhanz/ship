#!/usr/bin/env node
// Ship record writer — the deterministic writes at the end of a /ship:go
// workflow, which the go skill used to perform by following prose.
//
//   reconcile  takes the go workflow's result and writes what follows from it:
//              the `<phase>` done marks in PLAN.md, the REVIEW.md blocks, the
//              CONTEXT.md status, and for a downgraded verdict the VERIFY.md
//              status line and the fix phase. It prints a summary the skill
//              reports from, including the failing-set count for the fix-round
//              rule and the headless outcome word.
//   outcome    writes OUTCOME.json, the headless contract's file
//              (ship/docs/headless.md §4), and prints the same object for the
//              fenced block. `outcome <slug> clear` deletes it (the preamble).
//
// Zero dependencies. Every path prints one line of JSON and exits 0: a failure
// is `{ ok: false, warning }`, never a throw and never process.exit().
//
// Usage (from the checkout that holds the feature):
//   node record.cjs reconcile <slug> --result <file>
//   node record.cjs outcome <slug> <outcome> --detail "<one line>"
//   node record.cjs outcome <slug> clear

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { isValidSlug, parsePlan } = require(path.join(__dirname, 'plan-parse.cjs'));

const RESULT_FILE = '.go-result.json';
const OUTCOME_FILE = 'OUTCOME.json';

// The headless outcome vocabulary. ship/docs/headless.md §3 is the contract.
const OUTCOMES = [
  'done', 'needs-input', 'stuck', 'unresolved', 'blocked', 'verify-fail',
  'needs-context', 'exhausted', 'infrastructure', 'checkpoint', 'error',
];

const STOP_OUTCOMES = {
  NEEDS_CONTEXT: 'needs-context',
  EXHAUSTED: 'exhausted',
  CHECKPOINT: 'checkpoint',
  INFRASTRUCTURE: 'infrastructure',
};

const QUICK_SKIP = 'SKIPPED_QUICK';

function fail(warning) {
  return { ok: false, warning };
}

function firstLine(e) {
  return String((e && e.message) || e).split('\n')[0];
}

function resolveCwd(opts) {
  return opts && typeof opts.cwd === 'string' && opts.cwd !== '' ? opts.cwd : process.cwd();
}

function featureDir(cwd, slug) {
  return path.join(cwd, '.planning', 'features', slug);
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    return null;
  }
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) { /* best effort */ }
    throw e;
  }
}

const list = (v) => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined) : []);
const countBy = (keys) => keys.reduce((acc, k) => { acc[k] = (acc[k] || 0) + 1; return acc; }, {});

/** One line, with nothing a PLAN.md or Markdown line parser could read as structure. */
function oneLine(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
}

/** `oneLine`, with PLAN.md's own tags defused so text cannot open or close an element. */
function planText(value) {
  return oneLine(value).replace(/<(\/?(?:task|phase|name|files|action|verify|reference)\b)/gi, '&lt;$1');
}

/**
 * The workflow's return value, from whatever wrapped it. A task output file
 * holds it under `result`, sometimes as a JSON string; a file the skill wrote
 * holds it bare.
 */
function unwrapResult(value) {
  let v = value;
  for (let i = 0; i < 4; i++) {
    if (typeof v === 'string') {
      try { v = JSON.parse(v); } catch (e) { return null; }
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    if ('completed' in v || 'verdict' in v || 'stoppedAt' in v) return v;
    if ('result' in v) { v = v.result; continue; }
    return null;
  }
  return null;
}

function readStatus(contextText) {
  const fm = contextText.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const m = fm && fm[1].match(/^status:\s*(.+?)\s*$/m);
  return m ? m[1].replace(/^["']|["']$/g, '') : null;
}

/** Set `status:` in the leading frontmatter block. Returns false when there is none. */
function setStatus(dir, status) {
  const file = path.join(dir, 'CONTEXT.md');
  const text = readText(file);
  if (text === null) return false;
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm || !/^status:.*$/m.test(fm[1])) return false;
  if (readStatus(text) === status) return true;
  const block = fm[0].replace(/^status:.*$/m, () => `status: ${status}`);
  writeAtomic(file, block + text.slice(fm[0].length));
  return true;
}

// --- PLAN.md -----------------------------------------------------------------

/** Mark each named `<phase>` done. Returns the ids actually rewritten or already done. */
function markPhasesDone(text, ids) {
  const want = new Set(ids);
  const hits = parsePlan(text).phases.filter((p) => want.has(p.id));
  let out = text;
  for (const p of hits.slice().sort((a, b) => b.start - a.start)) {
    const statusRe = /(\s)status\s*=\s*"[^"]*"/;
    const tag = statusRe.test(p.tag)
      ? p.tag.replace(statusRe, (m, sp) => `${sp}status="done"`)
      : p.tag.replace(/\s*>$/, ' status="done">');
    out = out.slice(0, p.start) + tag + out.slice(p.start + p.tag.length);
  }
  return { text: out, marked: hits.map((p) => p.id) };
}

const bugText = (b) => [b.description, b.evidence, b.category, b.pattern].map((s) => String(s || '')).join(' ').toLowerCase();

/**
 * The defects a downgraded verdict leaves for a fix round: every bug above
 * low, plus a failed checklist row or trial merge that no bug already names.
 * The verifier records each of those as a bug as well, so the extra entries
 * are the exception; a row is taken as covered when a bug's text carries the
 * row's item (or the word "merge", for the trial merge).
 */
function fixTargets(verdict) {
  const bugs = list(verdict.bugs).filter((b) => b.severity !== 'low');
  const targets = bugs.map((b) => {
    const sites = list(b.sites).map(oneLine).filter(Boolean);
    const files = [...new Set([b.file, ...sites.map((s) => s.replace(/:\d+(?::\d+)?$/, ''))].map(oneLine).filter(Boolean))];
    const parts = [oneLine(b.description) || 'the open bug recorded in VERIFY.md'];
    if (b.evidence) parts.push(`Evidence: ${oneLine(b.evidence)}`);
    if (b.pattern) parts.push(`Defect class: ${oneLine(b.pattern)}. Fix every occurrence of it in the feature's changed files, each with a test.`);
    if (sites.length) parts.push(`Sites: ${sites.join(', ')}.`);
    return { name: oneLine(b.description) || 'open bug from VERIFY.md', files, action: parts.join(' ') };
  });
  const texts = bugs.map(bugText);
  for (const row of list(verdict.checklist)) {
    if (row.verdict !== 'FAIL') continue;
    const item = oneLine(row.item).toLowerCase();
    if (item && texts.some((t) => t.includes(item) || t.includes('checklist'))) continue;
    targets.push({
      name: `verify checklist item: ${oneLine(row.item)}`,
      files: [],
      action: `The verify checklist item "${oneLine(row.item)}" failed. Evidence: ${oneLine(row.evidence)}`,
    });
  }
  const merge = verdict.trial_merge;
  if (merge && merge.outcome === 'FAIL' && !texts.some((t) => t.includes('merge'))) {
    targets.push({
      name: 'trial merge with main',
      files: [],
      action: `Merge main into the branch and resolve what the trial merge hit. Evidence: ${oneLine(merge.evidence)}`,
    });
  }
  return targets;
}

/** Append a pending fix phase (bare tasks for a flat plan). */
function appendFixPhase(text, targets) {
  const { phases, tasks } = parsePlan(text);
  const numeric = tasks.map((t) => t.id).filter((id) => /^\d+$/.test(id)).map(Number);
  let nextId = (numeric.length ? Math.max(...numeric) : tasks.length) + 1;
  const taken = new Set(tasks.map((t) => t.id));
  const ids = [];
  const blocks = targets.map((t) => {
    while (taken.has(String(nextId))) nextId += 1;
    const id = String(nextId);
    taken.add(id);
    ids.push(id);
    return [
      `<task id="${id}" status="pending">`,
      `  <name>Fix: ${planText(t.name)}</name>`,
      `  <files>${planText(t.files.join(', '))}</files>`,
      `  <action>${planText(t.action)}</action>`,
      '  <verify>Run the command that reproduces the evidence above and confirm it no longer fails, then run the project test command.</verify>',
      '</task>',
    ].join('\n');
  });

  let phaseId = null;
  let body = blocks.join('\n\n');
  if (phases.length > 0) {
    const used = phases.map((p) => p.id.match(/^fix-(\d+)$/)).filter(Boolean).map((m) => Number(m[1]));
    const n = (used.length ? Math.max(...used) : 0) + 1;
    phaseId = `fix-${n}`;
    body = `<phase id="${phaseId}" name="Verify fix round ${n}" status="pending">\n\n${body}\n\n</phase>`;
  }
  return { text: `${text.replace(/\s*$/, '')}\n\n${body}\n`, phaseId, ids };
}

// --- REVIEW.md ---------------------------------------------------------------

const findingKey = (f) => [f.severity, f.file, f.description].map((s) => String(s || '')).join('\u0000');
const isBlocking = (f) => f.severity === 'critical' || f.severity === 'high' ||
  (f.severity === 'medium' && f.reproduced === true) || f.fix_class === true;

function evidenceLines(verifyRuns, filesReviewed) {
  const runs = list(verifyRuns);
  const count = (v) => runs.filter((r) => r.verdict === v).length;
  return [
    `Verify: ${runs.length} re-run — ${count('pass')} pass, ${count('fail')} fail, ${count('not_runnable')} not runnable`,
    `Reviewed: ${list(filesReviewed).length} file(s)`,
  ];
}

function findingLine(f, marker) {
  const desc = oneLine(f.description) + (f.reproduced === true ? ' (reproduced)' : '');
  const sites = list(f.sites).length ? ` — sites: ${list(f.sites).map(oneLine).join(', ')}` : '';
  return `- [${oneLine(f.severity)}] ${oneLine(f.file)}: ${desc}${sites} — ${marker}`;
}

/** The REVIEW.md blocks for one completed phase: round 1, and round 2 when a re-review ran. */
function reviewBlocks(ph) {
  const title = `## Phase ${oneLine(ph.phaseId)} — ${oneLine(ph.phaseName)}`;
  const introduced = new Set(list(ph.introducedByFix).map(findingKey));
  const unresolved = new Set(list(ph.unresolved).map(findingKey));
  const lines = [`${title} (round 1)`];

  if (ph.reviewStatus === QUICK_SKIP) {
    lines.push('Status: SKIPPED (--quick)', 'Review skipped by --quick — no reviewer ran by design.');
    return lines.join('\n');
  }

  lines.push(`Status: ${oneLine(ph.reviewStatus) || 'SKIPPED'}`, ...evidenceLines(ph.verifyRuns, ph.filesReviewed));
  const evidence = list(ph.builderEvidence);
  if (evidence.length) {
    const tasks = new Set(evidence.map((e) => String(e.task_id))).size;
    const zero = evidence.filter((e) => e.exit_code === 0).length;
    lines.push(`Builder evidence: ${tasks} task(s) — ${zero} exit 0, ${evidence.length - zero} non-zero`);
  }
  for (const f of list(ph.findings)) {
    const key = findingKey(f);
    let marker = 'recorded';
    if (introduced.has(key)) marker = 'new (round 2)';
    else if (unresolved.has(key)) marker = 'unresolved';
    else if (isBlocking(f) && ph.fixApplied === true) marker = 'fixed in fix round';
    lines.push(findingLine(f, marker));
  }

  if (ph.rereviewStatus) {
    lines.push('', `${title} (round 2)`, `Status: ${oneLine(ph.rereviewStatus)}`,
      ...evidenceLines(ph.rereviewVerifyRuns, ph.rereviewFilesReviewed));
    for (const f of list(ph.rereviewFindings)) {
      const key = findingKey(f);
      const marker = introduced.has(key) ? 'new (round 2)' : unresolved.has(key) ? 'unresolved' : 'recorded';
      lines.push(findingLine(f, marker));
    }
  }
  return lines.join('\n');
}

// --- reconcile ---------------------------------------------------------------

function failingCount(verdict) {
  const verdicts = list(verdict.criteria_verdicts);
  const criteria = verdicts.length
    ? verdicts.filter((c) => c.verdict === 'FAIL').length
    : Number.isInteger(verdict.criteria_failed) && verdict.criteria_failed > 0 ? verdict.criteria_failed : 0;
  return criteria +
    list(verdict.bugs).filter((b) => b.severity !== 'low').length +
    list(verdict.checklist).filter((row) => row.verdict === 'FAIL').length +
    (verdict.trial_merge && verdict.trial_merge.outcome === 'FAIL' ? 1 : 0);
}

/**
 * Apply one go-workflow result to the feature record.
 *
 * Safe to repeat for the same result (a run resumed after a compaction can
 * reach it twice): REVIEW.md carries a marker per result, and a VERIFY.md that
 * already records the downgrade gets no second fix phase.
 *
 * @param {string} slug
 * @param {unknown} rawResult - the workflow's return value, or a wrapper holding it under `result`
 * @param {{ cwd?: string }} [opts]
 */
function reconcile(slug, rawResult, opts) {
  if (!isValidSlug(slug)) return fail(`invalid slug '${String(slug)}'`);
  try {
    const dir = featureDir(resolveCwd(opts), slug);
    if (readText(path.join(dir, 'CONTEXT.md')) === null) return fail(`CONTEXT.md not found for ${slug}`);
    const result = unwrapResult(rawResult);
    if (!result) return fail('the result is not a go workflow result (no completed, verdict or stoppedAt)');
    if (result.feature !== undefined && result.feature !== null && String(result.feature) !== slug) {
      return fail(`the result is for feature '${String(result.feature)}', not ${slug}`);
    }

    const completed = list(result.completed);
    const verdict = result.verdict && typeof result.verdict === 'object' ? result.verdict : null;
    const stop = result.stoppedAt && typeof result.stoppedAt === 'object' ? result.stoppedAt : null;
    const planPath = path.join(dir, 'PLAN.md');
    const reviewPath = path.join(dir, 'REVIEW.md');
    const verifyPath = path.join(dir, 'VERIFY.md');
    const warnings = [];

    // 1. Phase marks.
    let plan = readText(planPath);
    let phasesMarked = [];
    if (plan === null) {
      warnings.push('PLAN.md not found — no phase was marked');
    } else {
      const ids = completed.map((ph) => String(ph.phaseId)).filter((id) => id !== 'all');
      const marked = markPhasesDone(plan, ids);
      phasesMarked = marked.marked;
      if (marked.text !== plan) {
        plan = marked.text;
        writeAtomic(planPath, plan);
      }
    }

    // 2. REVIEW.md, once per result.
    const marker = `<!-- go-result ${crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex').slice(0, 12)} -->`;
    const review = readText(reviewPath);
    const repeated = review !== null && review.includes(marker);
    if (completed.length > 0 && !repeated) {
      const head = review === null ? `# Review — ${slug}\n` : review.replace(/\s*$/, '\n');
      writeAtomic(reviewPath, `${head}\n${completed.map(reviewBlocks).join('\n\n')}\n\n${marker}\n`);
    }

    // 3. The reviewers' crash-recovery cache belongs to the run that just ended.
    fs.rmSync(path.join(dir, '.review-scratch'), { recursive: true, force: true });
    fs.rmSync(path.join(dir, RESULT_FILE), { force: true });

    // 4. Status, and the downgrade's two extra writes.
    let state;
    let fixPhase = null;
    let fixTasks = [];
    if (stop) {
      state = 'stopped';
    } else if (!verdict) {
      state = 'no-verdict';
      setStatus(dir, 'built');
    } else if (verdict.status === 'FAIL') {
      state = 'fail';
      setStatus(dir, 'plan-verified');
      if (verdict.downgraded_from) {
        const note = `FAIL (downgraded by go workflow from ${oneLine(verdict.downgraded_from)}: ${oneLine(verdict.downgrade_reason)})`;
        const verify = readText(verifyPath);
        const already = verify !== null && /^\*\*Overall Status:\*\*.*downgraded by go workflow/m.test(verify);
        if (verify === null) {
          warnings.push('VERIFY.md not found — the downgrade is not recorded in it');
        } else if (!already) {
          writeAtomic(verifyPath, /^\*\*Overall Status:\*\*.*$/m.test(verify)
            ? verify.replace(/^\*\*Overall Status:\*\*.*$/m, () => `**Overall Status:** ${note}`)
            : `${verify.replace(/\s*$/, '')}\n\n**Overall Status:** ${note}\n`);
        }
        const targets = fixTargets(verdict);
        if (plan !== null && !already && targets.length > 0) {
          const appended = appendFixPhase(plan, targets);
          writeAtomic(planPath, appended.text);
          fixPhase = appended.phaseId;
          fixTasks = appended.ids;
        }
      }
    } else {
      state = 'pass';
      setStatus(dir, 'done');
    }

    const headlessOutcome = stop
      ? STOP_OUTCOMES[stop.build && stop.build.status] || 'error'
      : state === 'pass' ? 'done' : state === 'fail' ? 'verify-fail' : 'error';

    const build = (stop && stop.build) || {};
    const summary = {
      ok: true,
      feature: slug,
      state,
      status: readStatus(readText(path.join(dir, 'CONTEXT.md')) || ''),
      verdict: verdict ? verdict.status : null,
      downgradedFrom: verdict && verdict.downgraded_from ? verdict.downgraded_from : null,
      failing: verdict && verdict.status === 'FAIL' ? failingCount(verdict) : 0,
      headlessOutcome,
      phasesBuilt: completed.length,
      phasesMarked,
      reviewFixes: completed.filter((ph) => ph.fixApplied === true).length,
      criteria: verdict ? { passed: verdict.criteria_passed, total: verdict.criteria_total } : null,
      bugs: verdict ? countBy(list(verdict.bugs).map((b) => b.severity || 'unknown')) : null,
      fixPhase,
      fixTasks,
      stopped: stop ? {
        phase: stop.phase && stop.phase.id !== undefined ? String(stop.phase.id) : null,
        status: build.status || 'NO_RESULT',
        taskId: build.stopped_at || null,
        missing: build.missing || null,
        reason: build.reason || null,
        tasksCompleted: build.tasks_completed === undefined ? null : build.tasks_completed,
        tasksTotal: build.tasks_total === undefined ? null : build.tasks_total,
        commits: list(build.commits),
      } : null,
      unresolved: completed.flatMap((ph) => list(ph.unresolved).map((f) => ({
        phase: String(ph.phaseId), severity: f.severity, file: f.file, description: oneLine(f.description),
      }))),
      concerns: completed.flatMap((ph) => list(ph.concerns).map((c) => ({ phase: String(ph.phaseId), concern: oneLine(c) }))),
      quickSkipped: completed.filter((ph) => ph.reviewStatus === QUICK_SKIP).map((ph) => String(ph.phaseId)),
      unsubstantiated: completed
        .filter((ph) => ph.reviewStatus !== QUICK_SKIP && !list(ph.verifyRuns).length && !list(ph.filesReviewed).length && !list(ph.builderEvidence).length)
        .map((ph) => String(ph.phaseId)),
      builderRounds: completed.filter((ph) => ph.builderRounds > 1).map((ph) => ({ phase: String(ph.phaseId), rounds: ph.builderRounds })),
      sync: result.sync && typeof result.sync === 'object' ? result.sync : null,
      salvageEvents: list(result.salvageEvents),
      repeated,
      warning: warnings.length ? warnings.join('; ') : null,
    };
    return summary;
  } catch (e) {
    return fail(`reconcile failed (${firstLine(e)})`);
  }
}

// --- outcome -----------------------------------------------------------------

/**
 * Write OUTCOME.json for a headless run's ending and return its content.
 *
 * @param {string} slug
 * @param {string} outcome - one of OUTCOMES
 * @param {{ cwd?: string, detail?: string }} [opts]
 */
function writeOutcome(slug, outcome, opts) {
  if (!isValidSlug(slug)) return fail(`invalid slug '${String(slug)}'`);
  if (!OUTCOMES.includes(outcome)) {
    return fail(`unknown outcome '${String(outcome)}' — expected ${OUTCOMES.join(', ')}`);
  }
  try {
    const cwd = resolveCwd(opts);
    const dir = featureDir(cwd, slug);
    const context = readText(path.join(dir, 'CONTEXT.md'));
    if (context === null) return fail(`CONTEXT.md not found for ${slug}`);
    let head = '';
    try {
      head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch (e) { /* not a repository, or no commit yet */ }
    const record = {
      schema_version: 1,
      feature: slug,
      outcome,
      status: readStatus(context) || 'unknown',
      timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      head,
      detail: oneLine(opts && opts.detail),
    };
    if (outcome === 'needs-input') {
      record.questions_file = path.posix.join('.planning', 'features', slug, 'QUESTIONS.md');
    }
    writeAtomic(path.join(dir, OUTCOME_FILE), JSON.stringify(record, null, 2) + '\n');
    return { ok: true, outcome: record };
  } catch (e) {
    return fail(`outcome failed (${firstLine(e)})`);
  }
}

/** Delete OUTCOME.json: a headless run's first act. An absent file is still `ok`. */
function clearOutcome(slug, opts) {
  if (!isValidSlug(slug)) return fail(`invalid slug '${String(slug)}'`);
  try {
    const file = path.join(featureDir(resolveCwd(opts), slug), OUTCOME_FILE);
    const removed = fs.existsSync(file);
    fs.rmSync(file, { force: true });
    return { ok: true, removed };
  } catch (e) {
    return fail(`outcome clear failed (${firstLine(e)})`);
  }
}

// --- CLI ---------------------------------------------------------------------

const VALUE_FLAGS = ['result', 'detail'];

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i]);
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!VALUE_FLAGS.includes(name)) flags[name] = true;
    else if (eq !== -1) flags[name] = arg.slice(eq + 1);
    else if (argv[i + 1] !== undefined) flags[name] = String(argv[++i]);
  }
  return { positionals, flags };
}

/**
 * Run one CLI command and return its result object.
 *
 * @param {string[]} argv - arguments after the script name
 * @param {{ cwd?: string }} [opts]
 */
function run(argv, opts) {
  try {
    const { positionals, flags } = parseArgs(Array.isArray(argv) ? argv : []);
    const [command, slug, word] = positionals;
    const cwd = resolveCwd(opts);
    if (command === 'reconcile') {
      if (typeof flags.result !== 'string' || flags.result === '') return fail('reconcile needs --result <file>');
      const text = readText(path.resolve(cwd, flags.result));
      if (text === null) return fail(`result file not found: ${flags.result}`);
      return reconcile(slug, text, { cwd });
    }
    if (command === 'outcome') {
      if (word === 'clear') return clearOutcome(slug, { cwd });
      return writeOutcome(slug, word, { cwd, detail: typeof flags.detail === 'string' ? flags.detail : '' });
    }
    return fail(`unknown command '${command === undefined ? '' : command}' — expected reconcile or outcome`);
  } catch (e) {
    return fail(`record failed (${firstLine(e)})`);
  }
}

module.exports = { reconcile, writeOutcome, clearOutcome, run, OUTCOMES, QUICK_SKIP, RESULT_FILE };

if (require.main === module) {
  let result;
  try {
    result = run(process.argv.slice(2), { cwd: process.cwd() });
  } catch (e) {
    result = fail(`record failed (${firstLine(e)})`);
  }
  // No process.exit(): stdout to a pipe is asynchronous on Windows and an
  // explicit exit can truncate the one line the skill parses.
  process.stdout.write(JSON.stringify(result) + '\n');
}

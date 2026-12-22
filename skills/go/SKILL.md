---
name: go
description: Use when you want to take a feature (an idea, a ledger row, or one already in flight) through plan, build and verify, and with --pr on to a pull request
effort: medium
allowed-tools: Read, Write, Edit, WebSearch, WebFetch, Bash, Glob, Grep, Agent, Workflow, TaskStop, ToolSearch, Skill, AskUserQuestion, EnterWorktree
argument-hint: "[\"idea\" | feature-name] [--pr] [--confirm] [--headless] [--quick] [--fix-rounds <n>]"
---

Run everything that remains for one feature: plan, plan review, build, verify and fix rounds, stopping when the feature is verified. It starts from a quoted idea (brainstormed first), a ledger row that has no folder yet, or a feature already in flight, and it picks up an in-flight feature wherever its status says it stopped. Planning and plan revision run inline here, the plan review runs in one fresh-context agent, and the build→verify spine runs in a Workflow, so per-agent output never enters this conversation.

The run spans several turns. Whenever it continues (a workflow notification, a skill returning, a compaction), come back to this skill's sections.

**Flags.**

- `--pr`: after a passing verify, push the branch and open a ready-for-review pull request, with no prompt after the brainstorm. See **Authorization** and the **No-prompt rule**.
- `--confirm`: stop at a "Ready to build?" gate before the build (section 3). Without it the build starts as soon as the plan is approved.
- `--headless`: for unattended runs (e.g. a spawned `claude -p`) where no interactive prompt can fire. It degrades every interactive point deterministically per the contract in `${CLAUDE_PLUGIN_ROOT}/ship/docs/headless.md` — read that file when the flag is present; it is the contract of record for QUESTIONS.md, OUTCOME.json, the outcome vocabulary, and the workflow wait rule below. `--pr` is refused under `--headless`: terminate as `error` before anything else runs, with detail "`--pr` is not available under `--headless`: a pull request is never opened unattended".
- `--fix-rounds {n}`: the fix-round budget, a whole number 0–3, default 2 (section 6b). `0` stops at the first verify FAIL.
- `--quick`: skip the per-phase review and narrow verification to the acceptance criteria. It suits a trivial, small-diff change whose criteria are test-backed, and nothing else. `--profile quick` is accepted as the same flag; any other `--profile` value is ignored.
- `--auto`: accepted and ignored. It used to skip the build gate, which is now off unless `--confirm` is passed.
- `--resume`: internal, passed only by the compaction hook. It keeps the run record's counters.

**Authorization (`--pr`).** Typing `/ship:go … --pr` (or `/ship:auto`, its alias) authorizes one push and one ready-for-review pull request for this feature. The run never merges, never force-pushes, never opens a draft, and never pushes or opens a PR on a run that did not pass verification (a PASS, or an INCONCLUSIVE with the override recorded in VERIFY.md). `--pr` counts only when it is in this invocation's arguments: the run record, a hook note or any other file never supplies it, and without it nothing is pushed. A harness permission prompt on `git push` or `gh pr create` depends on the user's permission mode and is outside this skill's control.

**No-prompt rule (`--pr` and `--headless`).** After the brainstorm, a `--pr` run asks one kind of question: a plan-review `NEEDS_INPUT` (section 2a, step 3). A headless run asks none. Every other point where a step would ask has a fixed replacement, and the rule applies to every skill this run invokes:

- `/ship:plan` clarifying or open questions → decide, and record the decision in PLAN.md `## Decisions`, marked as decided by the run.
- A builder `NEEDS_CONTEXT` → not asked; a stop.
- Finish's PR / merge / keep choice and its archive-outcome question → section 7.
- A test command that cannot be detected → a stop.

**Shell commands.** Edit PLAN.md, CONTEXT.md and REVIEW.md with Edit or Write, never `cat >>` or a heredoc, and keep every other Bash call one plain command — no shell functions, `for` loops or `cd … &&` chains. A worktree-isolated session refuses any command it cannot verify stays inside the worktree, and each refusal costs a turn. Stage files by explicit path (`git add -- {paths}`); the safety gate blocks the `-A` form even when paths follow it. Never stage `AUTO.json`, the run record of section 1a.

### Headless workflow wait (every Workflow invocation)

**The Workflow tool does not return the workflow's result.** It launches the workflow in the background and returns a Task ID immediately; the result arrives later as a completion notification.

Interactively that is fine and **must not change**: report that the workflow is running and end the turn — the session outlives it, `/workflows` shows progress, and the notification lands back here. Blocking an interactive run for the length of a build would be a worse bug than the one this rule fixes.

Under `--headless` it is fatal. `claude -p` exits when the turn ends, so a turn that ends mid-workflow kills or orphans it: the run exits cleanly having produced no outcome, leaves CONTEXT.md mid-flight, and can leave agent processes still writing to the worktree after the caller believes it finished.

So under `--headless`, after EVERY Workflow invocation in this skill (section 5's build→verify spine, once per fix round) do not end the turn until that workflow is terminal:

1. Take the Task ID from the Workflow tool result (it reports `Task ID: {id}`).
2. If the completion notification already arrived while you were still in the launching turn — short workflows do finish that fast — the result is in hand. Skip to reconciling it.
3. Otherwise block in a **foreground** Bash call on the workflow's output file. The harness keeps `{task_id}.output` in the session's `tasks/` directory: it is empty while the workflow runs and holds the workflow's result JSON once it ends. Run this with the Bash `timeout` set to `600000` (600000 ms is the Bash tool's maximum, not a tuning choice), substituting the Task ID:

   ```bash
   id={task_id}; n=0
   until f=$(find /private/tmp /tmp "${TMPDIR:-/tmp}" -path "*/tasks/$id.output" 2>/dev/null | head -1); [ -s "$f" ] || [ $n -ge 114 ]; do sleep 5; n=$((n+1)); done
   [ -s "$f" ] && echo "DONE $f" || echo RUNNING
   ```

   Do not wait any other way. There is no `TaskOutput` tool in current Claude Code builds, so a rule that needs one leaves nothing to block on. `run_in_background` Bash and `Monitor` return at once, so the turn ends and `claude -p` exits anyway. And the `"type":"result"` lines in the workflow's `journal.jsonl` mark individual agents finishing, not the workflow, so watching them ends the wait early. `TaskStop` may be a deferred tool. Load it with `ToolSearch` using `select:TaskStop` before step 5 needs it.
4. Read the line the call prints. A build spine routinely outlasts ten minutes, so one call is not enough: while the status is still running, repeat step 3 (the call printed `RUNNING`) — up to **12 calls** (a 2-hour ceiling). On `DONE`, the file it names holds the workflow's result: pass that file to section 6's reconcile command. Do not wait for a separate notification on top of it. If a completion notification lands between calls, reconcile from its `<output-file>`.
5. If the ceiling is reached with the task still running, call `TaskStop` on the Task ID **before** terminating, then terminate as `error` per section 6 with detail `workflow exceeded the 2-hour headless wait cap`. Stopping first is what holds the guarantee that nothing is still writing to the worktree once the run returns.

## 1. Resolve the Start

First parse flags out of `$ARGUMENTS`, in any argument order: strip `--pr`, `--confirm`, `--headless`, `--auto` and `--resume`, recording whether each was present. Strip `--quick` the same way, and `--profile {value}` (both the `--profile quick` and `--profile=quick` forms), which counts as `--quick` when the value is `quick`. Strip `--fix-rounds {n}`; it must be a whole number 0–3, and any other value is treated as absent. Whatever remains is the **start text**.

Run the lookup, always unfiltered (never put a name on the command line: a filtered call answers a typo with an empty map, which reads as "no features exist"), and parse its one line of JSON:

```bash
node "${CLAUDE_PLUGIN_ROOT}/ship/find-features.cjs"
```

`features` is a map keyed by slug; each entry carries `dir`, `status`, `location` (`main` | `worktree` | `archive`), `branch`, `path` (the checkout that holds it), `here`, `owner` (`sole` | `branch` | `cwd` | `ambiguous`) and `candidates`. Surface a non-null `warning`.

A **slug-shaped token** is a start text with no whitespace that matches `^[a-z0-9][a-z0-9-]*$`. Take the first case that applies:

1. **Empty start text** → the one live feature (`location` `main` or `worktree`) whose `status` is not `done`. If several qualify, show them (slug, status, location) and ask which. If none exist, ask the user to describe the idea, then treat the answer as case 6.
2. **A slug-shaped token that is a key in `features` with `location` `main` or `worktree`** → **in flight**. If `owner` is `ambiguous`, stop and list the `candidates` (path, branch, status). If `here` is false, the run has to happen where the feature lives: say "`{name}` lives in `{path}` on `{branch}`", call `EnterWorktree` with `path:` set to the entry's `path`, and continue from there; if that fails, stop and say where the feature lives. Read CONTEXT.md from the entry's `dir`.
3. **A slug-shaped token that matches a ledger row** under `## Now`, `## Next` or `## Someday` and has no folder → **new**. The feature name is the slug and the idea is the row's one-liner verbatim. (The ledger's path comes from the `## Ledger Row` section of `${CLAUDE_PLUGIN_ROOT}/skills/start/SKILL.md`.)
4. **A slug-shaped token found only in the archive** → say the feature is already shipped, and stop.
5. **A slug-shaped token that matches nothing** → report `{slug}` as not found in any checkout or the archive, list the live features as `{slug} [{status} · {location}]` and the ledger rows so a typo is visible, say that a new idea needs a description, and stop. Do not offer to start a feature under that name: a near-miss is far more likely a typo, and that is how a second directory gets created for work already in flight.
6. **Anything else** → **new**. The idea is the start text and the slug is derived as `/ship:start` does. If that slug is already a live feature, treat it as in flight (case 2).

**New: brainstorm first.** The brainstorm is interactive and runs in this conversation, never in a subagent (`AskUserQuestion` fails there). Read `${CLAUDE_PLUGIN_ROOT}/skills/start/SKILL.md` and follow its `## Setup`, `## Brainstorm`, `## Ledger Row` and `## Offer the Worktree` sections with the feature name and idea from above, including the confirm-before-writing gate. Skip its report and carry on here with the feature at `brainstormed`. With `--pr` there are two differences, because a pull request needs its own branch:

- The worktree question is not asked: take yes.
- When the session is already inside a linked worktree, do not build on that worktree's branch. Once the summary is confirmed, run the section's `git worktree add` first, write CONTEXT.md directly into `$MAIN_ROOT/.claude/worktrees/{name}/.planning/features/{name}/`, and call `EnterWorktree` on it. There is nothing to copy or remove.

If `git worktree add` or `EnterWorktree` fails under `--pr`, stop, leave the feature directory where it is, and say to open a session in the worktree and run `/ship:go {name} --pr`.

**Under `--headless`** resolution never asks, never brainstorms and never changes checkout. Only two starts are valid: a slug that is in flight with `here` true, or an empty start text with exactly one unfinished feature here. Anything else terminates with outcome `error` and a detail line naming the problem (per the headless termination rule in section 6).

**Headless preamble:** when `--headless` is present, immediately after resolving the feature run `node "${CLAUDE_PLUGIN_ROOT}/ship/record.cjs" outcome {name} clear`, which deletes `.planning/features/{name}/OUTCOME.json` — the run's first act. A fresh one is written as the run's last act, so a missing file after the process exits signals a mid-flight death. From here on, every terminal path in this skill must end via the **headless termination** rule defined in section 6.

## 1a. Record the Run

**Branch guard (`--pr` only).** A `--pr` run ends in `git push -u origin HEAD` with no prompt, so it must never run on the base branch. An in-flight feature can sit there when the user declined the worktree. Check from the checkout that holds the feature:

```bash
BRANCH=$(git rev-parse --abbrev-ref HEAD)
BASE=$(git rev-parse --verify main &>/dev/null && echo main || echo master)
ORIGIN_DEFAULT=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
echo "branch=$BRANCH base=$BASE origin-default=$ORIGIN_DEFAULT"
```

The guard **fails** when `BRANCH` equals `BASE`, equals a non-empty `ORIGIN_DEFAULT`, or is `HEAD` (a detached checkout has no branch to open a PR from). On a failure, stop here: run nothing further, run `node "${CLAUDE_PLUGIN_ROOT}/ship/auto-run.cjs" end {name}` so a record an earlier run left is not re-injected after a compaction, and report that the feature is on the base branch `{branch}` (or a detached HEAD), that nothing was pushed, and that the unblock is to move it onto its own branch, for example `git switch -c feature/{name}`, then `/ship:go {name} --pr`.

**The run record.** Every run, with or without `--pr` or `--headless`, records itself from the checkout that holds the feature:

```bash
node "${CLAUDE_PLUGIN_ROOT}/ship/auto-run.cjs" start {name} --session "${CLAUDE_SESSION_ID}"
```

Append `--pr` and `--quick` when they were passed, `--fix-rounds {n}` when it was given, and `--resume` when it was passed. On a `--resume`, `record.quick` stands in for the flag. The helper prints `{ ok, resumed, record }`. The record (`.planning/features/{name}/AUTO.json`) holds the fix-round counters and any workflow in flight, and it is what the compaction hook re-injects so the run survives a compaction. Without `--resume` the counters start fresh. `ok: false` → stop and report its `warning`.

Two rules follow from it, and they hold in every mode:

- **Around every Workflow invocation:** right after invoking, run `node "${CLAUDE_PLUGIN_ROOT}/ship/auto-run.cjs" workflow {name} build {task-id}`; once that workflow's result is reconciled, run `node "${CLAUDE_PLUGIN_ROOT}/ship/auto-run.cjs" workflow {name} clear`.
- **At every ending:** when this skill's run ends (a report, a stop, any plan-review terminal, a headless termination), run `node "${CLAUDE_PLUGIN_ROOT}/ship/auto-run.cjs" end {name}` so a later compaction does not restore a finished run. A turn that ends only to wait for a workflow is not an ending. Section 7's `--pr` path is the one exception: there the archive deletes the record.

## 1b. Check the Workflow Tool

Section 5 needs the Workflow tool, and a session does not always have it: some sessions (worktree sessions most often) start without it, so `Workflow` is neither in the tool list nor returned by `ToolSearch`. Check once, before routing: if `Workflow` is not in your tool list, run `ToolSearch` with `select:Workflow`. If it is still not available, stop:

- Say: "The Workflow tool is not available in this session, so /ship:go cannot run here. Start a new session (from the main checkout if this one is a worktree session) and run /ship:go {name} again." Change nothing: CONTEXT.md keeps its status. Under `--headless`, terminate as `error` with the same line as `detail`.
- **Never hand-run the workflow instead.** Do not invoke the builder, reviewer or verifier agents directly, and do not write REVIEW.md entries or a verdict yourself. The workflow script's guards (blocking findings, verdict downgrade, salvage) exist only inside it, and there is no second implementation.

## 1c. Resume a Recorded Workflow

Only when the run record's `workflow` is set, which means a compaction happened while a workflow was in flight. Do not launch another workflow. Look for its result:

- **The completion result is in the conversation, or the task's output file is non-empty** (the lookup from step 3 of the **Headless workflow wait**, run once for the recorded `taskId`, with no loop): apply section 6 to that result, clear the recorded workflow, and carry on from there.
- **The output file exists and is empty:** the workflow is still running. Say so and end the turn; its notification brings the run back here.
- **Neither can be found:** the result is lost. Clear the recorded workflow and continue at section 2, which resumes from PLAN.md's task marks and the head-stamped VERIFY.md. First, when CONTEXT.md already reads `done`, set it back to `built`. Section 6 never reconciled that verdict, so a PASS the workflow downgraded to FAIL would otherwise reach section 7. From `built`, the workflow re-runs verification only (the verifier salvages its VERIFY.md) and the downgrade is applied again.

## 2. Advance Pre-Build Steps (inline)

Route on the feature's `status` and run these inline, in order, until the feature reaches `plan-verified`:

| Status | Action |
|--------|--------|
| `brainstormed` | Invoke the `/ship:plan` skill, also when a PLAN.md already exists: at this status it is an unfinished plan, which the skill continues. Never review or build it. On success the status becomes `planned`. |
| `planned` | Run the plan review (section 2a). |
| `done` | Go to section 7. Under `--headless`, do NOT invoke `/ship:finish` — terminate with outcome `done` and detail "feature already done; finish is never attempted headlessly". |

(A feature reaches `brainstormed` through section 1's brainstorm or `/ship:start`. An interview can't run unattended, so a headless run never brainstorms.)

## 2a. Plan Review

One independent review, at most one revision, and one re-review. There is no loop: a plan that is still not approved after one revision goes back to the user.

**Headless pre-check:** under `--headless`, before the first review, check for `.planning/features/{name}/QUESTIONS.md` and run the answer round-trip in **`ship/docs/headless.md` §7**: answered → the answers are the settled input to step 3's revision, which runs before any review and is followed by step 4's re-review against the findings recorded in PLAN.md (archive the file once the revision has landed); unanswered → terminate as `needs-input` (detail: "QUESTIONS.md awaiting answers", `questions_file` set) without reviewing; absent → start at step 1.

1. **Review.** Invoke the Agent tool with `subagent_type: "ship:ship-plan-reviewer"` and the prompt `Review the plan for feature: {name}. This is review round 1.` The reviewer has a fresh context and did not write the plan; that independence is the point, so never review the plan yourself. Its final message is a fenced `plan_review_result` block: `{ feature, complete, status, examined, findings }`. Parse it. It counts as a review only when `complete` is `true`.

   **No completed review** (the agent died, returned no block, or `complete` is not `true`, even with zero findings): run `git hash-object .planning/features/{name}/PLAN.md` and Read `.planning/features/{name}/.review-scratch/plan-round-{round}.json`, the record the reviewer writes as it goes. If it parses, its `plan_hash` equals that hash and `complete` is `true`, adopt its `findings` as the review. Otherwise invoke the reviewer once more (it resumes from that record). A second failure is **`BLOCKED`**: a plan is never approved without a completed review.

2. **Zero CRITICAL findings → `APPROVED`.**

3. **CRITICAL findings on round 1 → revise once, in this session.** First append the review to PLAN.md under `## Plan Review` (create the section if absent), so the revision has a durable input:

   ```markdown
   ### Review 1 — NEEDS-REVISION

   1. [CRITICAL] Task {task_id} / {file} — {description}
      evidence: {evidence}
      recommendation: {recommendation}
   ```

   Then invoke the Skill tool: `ship:plan` with args `{name}`. Its **Replan Mode** applies: it verifies each finding against the code (a reviewer can be wrong), makes surgical edits that keep every task id, never touches CONTEXT.md, and appends a `### Round {n} — /ship:plan` subsection with one `revised:` or `disproved:` line per finding.

   **A finding only the user can settle.** Most findings are settled from CONTEXT.md, the codebase or existing conventions: choose, apply, and record the choice under PLAN.md `## Decisions`. A finding is a question for the user only when the answer changes the plan's structure **and** cannot be settled from any of those. Then:
   - **Interactive, including `--pr`:** ask it directly with AskUserQuestion (2–4 concrete options; the automatic Other option covers anything else), apply the answer, and record it under `## Decisions`. This is the `NEEDS_INPUT` question, the one a `--pr` run may ask.
   - **Headless:** do NOT call AskUserQuestion. Apply every revision that does not depend on the answer, write `.planning/features/{name}/QUESTIONS.md` in the format specified in **`ship/docs/headless.md` §6**, leave CONTEXT.md at `planned`, and terminate as `needs-input` with `questions_file` set. A third park for the same feature (two answered files already archived, **§7**) still writes the file and carries the detail "re-invocation cap reached — escalate to a human".

4. **Re-review.** Invoke the reviewer again with the prompt `Review the plan for feature: {name}. This is review round 2. Prior CRITICAL findings:` followed by the round-1 CRITICAL findings as a JSON array. It checks that each is resolved and raises new findings only when they would break the build. Step 1's rule for a review that did not complete applies. Zero CRITICAL findings → `APPROVED`. Any left → **`UNRESOLVED`**: there is no second revision.

### Write the outcome block

**Not when round 1 is `BLOCKED`.** Leave PLAN.md untouched then: the scratch record is tied to PLAN.md's hash, and any edit makes the re-run ignore it and start over. The report carries the outcome instead.

On every other terminal status, before branching, record the outcome in `.planning/features/{name}/PLAN.md`: ensure a `## Plan Review` section exists — **create it if absent**, since on a clean round 1 nothing has written it yet — then append it with the Edit tool:

```markdown
### Outcome — {APPROVED | UNRESOLVED | BLOCKED | NEEDS_INPUT}

**Reviews:** {1 or 2}
[One line per review:]
- Review {n}: {status}, {criticals} critical
[If a review was adopted from its scratch record:] - Review {n} adopted from its scratch record
```

### Branch on the outcome

- **`APPROVED`** — set CONTEXT.md `status: plan-verified`. The outcome block additionally lists the examined files and any WARNING/SUGGESTION findings, each WARNING followed by its disposition from **Apply the warnings** below. Continue to section 3.
- **`UNRESOLVED`** — leave CONTEXT.md `status: planned`. Report the surviving CRITICAL findings, and tell the user to run `/ship:plan {name}` (its replan mode picks the findings up) and then `/ship:go {name}`. Stop.
- **`BLOCKED`** — leave CONTEXT.md `status: planned`. Report that the review did not complete in two attempts, what the scratch record says was and was not checked, and any findings in it. Say whether PLAN.md was already revised (it was if step 3 ran), and recommend re-running `/ship:go {name}`. Stop.
- **`NEEDS_INPUT`** (headless only) — as step 3 says.

**Invariant:** only `APPROVED` advances the status machine. `UNRESOLVED`, `BLOCKED` and `NEEDS_INPUT` all leave CONTEXT.md at `planned` and never proceed to build.

**Scratch cleanup.** After the branch, delete `.planning/features/{name}/.review-scratch/plan-round-*.json` on every outcome except `BLOCKED` (a re-run resumes from the round-1 record). Each record is fingerprinted with the PLAN.md hash it was written against, so a leftover is not dangerous, only useless. On `APPROVED`, section 6 clears the whole directory anyway.

### Apply the warnings (`APPROVED` only)

A WARNING does not block approval, but a per-task builder reads its brief, not `## Plan Review`, so a warning left in the outcome block reaches nobody. Before section 3, give every WARNING in the approved result exactly one disposition, written after it in the outcome block:

- **`*Applied:* {what changed}`** — the warning names a task (`task_id` is set) and its evidence holds when you check it with one Read or Grep (a reviewer can be wrong). Edit only that task's `<files>`, `<reference>`, `<action>` or `<verify>` in PLAN.md. Never renumber a task id, never add or remove a task, and never touch a task the warning does not name.
- **`*Not applied:* {evidence}`** — the check disproved the warning.
- **`*Needs the user:* {what must be decided}`** — the warning names no task, or acting on it would add or remove a task or change CONTEXT.md (an acceptance criterion, a decision, the scope). **Never edit CONTEXT.md here**: every requirement in it is one the user confirmed, and a criterion rewritten on a reviewer's say-so is no longer theirs.

SUGGESTION findings are listed and not applied. The dispositions are written the same way in every mode; a `Needs the user` warning does not stop the run, because a WARNING never blocks — it is shown in the section 3 summary, which prints whether or not the gate fires.

## 3. Plan Approval Gate (`--confirm` only)

When status is `plan-verified` (whether the plan review just approved it or the feature was already there), and not when resuming from `building`:

1. Read `.planning/features/{name}/PLAN.md`; count tasks and phases.
2. Show a compact summary: feature, task count (and phase count), Must Deliver items, the task list grouped by phase, the count of any plan-review warnings, and every warning marked `Needs the user` in full. The summary prints on every run.
3. Without `--confirm`, or under `--headless`, continue to section 4: there is no gate.
4. With `--confirm`, AskUserQuestion: "Ready to build?" — options **Proceed** / **Adjust first**. **Adjust first** → stop; tell the user to `/ship:plan {name}` then `/ship:go`. **Proceed** → continue.

## 4. Pre-Build Prep

1. Build the ordered list of **pending phases** with the task lister:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/ship/plan-tasks.cjs" {name}
   ```

   It prints one JSON line, `{ feature, phases: [{ id, name, tasks: [{ id, name, docsOnly }] }], warning }`, and always exits 0. Pass its `phases` (each with `tasks`) to section 5 as-is. Its documented behavior matches the old manual rules: each `<phase>` whose `status` != `done` is listed with its pending tasks; a flat plan (no `<phase>` elements) is a single pseudo-phase `{id: "all", name: "all"}`; and when no pending phases remain but pending `<task>`s exist outside any phase (fix tasks appended by an older verifier), they also form the `{id: "all", name: "all"}` pseudo-phase — its builder prompt says to execute all pending tasks in the plan, which sweeps them up.

   **Fallback:** if it prints a non-null `warning`, or an empty `phases` while PLAN.md has pending tasks, fall back to building the list by hand from PLAN.md by the rules above, as `{id, name}` phases **without** `tasks` — a phase with no task list builds per-phase, so a misparse degrades to the old path rather than skipping work. A malformed layout is one such warning: a `<task>` or `<phase>` still open at end of file, or a closing `</task>` that is not alone on its line (which would swallow the next task), comes back as `warning: "malformed PLAN.md: …"` naming the lines. Say that you fell back, and why.

   **Not a fallback case:** a warning that begins `unsafe id in PLAN.md` (or contains it) means a pending phase or task id is not a plain token — letters, digits, dot, underscore or dash, starting with a letter or digit. Ids are written into shell commands in the builders' prompts, so the workflow refuses such an id as well and a hand-built list would only fail there. Do not build the list by hand and do not pass the id on: stop, report the ids the warning names, and tell the user to correct them in PLAN.md (under `--headless`, terminate as `error` with the warning as `detail`).
2. If status is `built` (build already complete, verify only), use an **empty** phase list — the workflow will skip straight to verify.
3. Set CONTEXT.md frontmatter `status: building` (unless already `built`).

## 5. Run the Build→Verify Workflow

Invoke the Workflow tool:

```
Workflow({
  scriptPath: "${CLAUDE_PLUGIN_ROOT}/ship/workflows/go.workflow.js",
  args: {
    feature: "{name}",
    phases: [ {id, name, tasks}, ... ],
    quick: {true | false},
    syncMain: true,
    shipRoot: "${CLAUDE_PLUGIN_ROOT}"
  }
})
```

`syncMain: true` is always passed: before the verifier runs, a builder merges main into the feature branch (`sync:main`), resolving only mechanical conflicts — rows both sides appended to the same shared file — and aborting the merge on anything that needs a judgement. The verifier's trial merge then checks a branch that already contains main, instead of failing it on a conflict that a fix round and a full re-verification would otherwise have to clear. It never rebases, pushes, or runs on the default branch, and it stands down while a verification's scratch record exists so a salvage can still resume. The workflow treats an absent `syncMain` as off, so older callers keep the old behavior.

A phase that carries `tasks` (from section 4) is built by one fresh, brief-fed builder per pending task; a phase without a task list is built by one builder for the whole phase. `shipRoot` is the absolute plugin root: it is how the workflow's agents find the brief, tick and review-package scripts (`ship/task-brief.cjs`, `ship/tick.cjs`, `ship/review-package.cjs`).

`quick` is `true` only when `--quick` was passed (or the resumed record says so). Pass it as a real JSON boolean. A quick run has no per-phase reviewer and its verifier checks the acceptance criteria, the carried findings, the trial merge and the repo checklist, and skips the discretionary bug hunt.

Under `--headless`, block on the returned Task ID before reading the result — see **Headless workflow wait** above. This is the invocation the wait rule exists for: the build→verify spine is the long one, and a headless turn that ends here strands it. Interactively, behave as before — report that it is running and end the turn.

The workflow builds each phase (a builder per task, then a reviewer that re-verifies and reads the diff, then one fix round for blocking findings and a re-review), merges main in, and runs the verifier, which writes VERIFY.md. A builder that runs out of turn budget is continued by fresh builders, up to 5 rounds, while tasks keep landing. Agent output stays inside the workflow: what comes back is one structured result, and section 6 hands it to a helper.

## 6. Reconcile & Report

The workflow's result is applied to the feature record by a helper, never by hand. Give it the file that holds the result: the task's output file (the completion notification's `<output-file>`, or the file the headless wait printed). When the result exists only in the conversation, Write it as JSON to `.planning/features/{name}/.go-result.json` and pass that path; the helper deletes it.

```bash
node "${CLAUDE_PLUGIN_ROOT}/ship/record.cjs" reconcile {name} --result {file}
```

It marks each completed `<phase>` done in PLAN.md, appends the phase reviews to REVIEW.md, deletes `.review-scratch/`, and settles CONTEXT.md's status: `done` on PASS or INCONCLUSIVE, `plan-verified` on FAIL, `built` when there is no verdict and nothing stopped, unchanged on a stop. For a verdict the workflow downgraded (a PASS or INCONCLUSIVE that still carried an open bug, a failed checklist row or a failed trial merge) it also rewrites VERIFY.md's `**Overall Status:**` line and appends the pending fix phase to PLAN.md, because the verifier wrote neither. A second call for the same result changes nothing and says `repeated: true`.

It prints one line of JSON:

```
{ ok, state, status, verdict, downgradedFrom, failing, headlessOutcome,
  phasesBuilt, phasesMarked, reviewFixes, criteria, bugs, fixPhase, fixTasks,
  stopped, unresolved, concerns, quickSkipped, unsubstantiated,
  builderRounds, sync, salvageEvents, repeated, warning }
```

`ok: false` → stop and report the `warning` (under `--headless`, `error`). Surface a non-null `warning` on an `ok` result too. Then route on `state`:

- **`pass`** → section 7.
- **`fail`** → section 6b. A phase is marked done even when it carries `unresolved` review findings (one fix round only; the verifier is the backstop), so they go in the report. The workflow handed them to the verifier as mandatory targets: check that each appears in VERIFY.md's Carried Review Findings table, and say so in the report when one does not.
- **`no-verdict`** → every phase built but the verifier produced no result. The status is now `built`. Check `git log` to confirm the build commits landed, and tell the user to re-run `/ship:go {name}`: from `built`, section 4 passes an empty phase list and the workflow goes straight to verify.
- **`stopped`** → a build phase (or the verifier, when `stopped.phase` is `verify`) stopped. The status is left as it was. Report `stopped.status`, `stopped.reason` and `stopped.commits`: a stopped phase is usually partly built, and those commits are real.
  - `EXHAUSTED`: the phase outlived several builders. Report `tasksCompleted / tasksTotal`, and suggest re-running `/ship:go {name}` to continue or `/ship:plan {name}` to split the remaining tasks.
  - `INFRASTRUCTURE`: the connection to the API failed or the usage window ran out. Nothing about the plan is wrong and every committed task is kept. Recommend re-running `/ship:go {name}`. Do not suggest splitting tasks or replanning: that is `EXHAUSTED`'s advice.
  - `CHECKPOINT`: report the conflict in `stopped.reason`; the decision is the user's.
  - `NEEDS_CONTEXT`: see below.

**Builder needs context (`NEEDS_CONTEXT`).** A task needs something that is in neither the plan nor the codebase, and `stopped.missing` says what. The workflow cannot prompt mid-run, so the question is asked here and the workflow runs again. Under `--headless` and with `--pr` it is never asked: the run stops.

1. Ask one AskUserQuestion built from `stopped.missing`: "The builder needs this to continue: {missing}. How should it proceed?", header "Context". Offer 2-4 plausible options; the automatic Other option covers a free-form answer.
2. Record the answer where the next builder reads it: with Edit, append the line `Context from the user: {answer}` to the end of the `<action>` of task `stopped.taskId` in PLAN.md. A builder reads its task, not this conversation. Never write a secret into PLAN.md: when the answer is a credential, record where the builder finds it (an environment variable name, a file path) instead. Never edit CONTEXT.md here.
3. Go back to section 4: rebuild the pending phase list and run section 5's workflow again. Tasks already committed are marked done and are skipped.

Cap this at 2 questions per run. On a third `NEEDS_CONTEXT`, report it with `missing` and stop.

## 6b. Fix Rounds

Applies in every mode when the reconciled verdict is a FAIL (including a downgrade). Nearly every feature needs at least one fix round, so the run builds the fix phase it was just handed and verifies again, a bounded number of times, before it reports the FAIL.

It does not apply to a `stopped` or `no-verdict` state: those are stops, reported as section 6 says.

The reconcile summary's `failing` is the size of the failing set: FAIL acceptance criteria, open bugs above `low`, FAIL checklist rows, and a FAIL trial merge. Pass it to the helper that decides:

```bash
node "${CLAUDE_PLUGIN_ROOT}/ship/auto-run.cjs" verdict {name} {failing}
```

It prints `{ ok, next, reason, used, budget, trend }`. This is the one fix-round rule, and it lives in code: a round runs only while a budget round remains (`--fix-rounds {n}`, default **2**; `0` turns fix rounds off), PLAN.md has a pending fix task, and the failing set is strictly smaller than at the previous verify (the first is exempt). A round that does not shrink the set is not converging, and the decision belongs to the user.

- **`next: fix-round`** → go back to section 4: rebuild the pending phase list (it is now the fix phase), set `status: building`, run section 5's workflow with the same args (and, under `--headless`, the same wait), and reconcile with section 6. Each workflow invocation has its own 2-hour headless wait ceiling.
- **`next: stop`** → report the FAIL with its `reason` (`budget spent`, `no fix task`, `not shrinking`) and `trend`. Under `--headless` this is the `verify-fail` termination.
- **`ok: false`** → a stop, reported with the `warning`.

A second call for the same VERIFY.md returns the same decision with `repeated: true` and spends nothing, so re-entering this section after a compaction is safe.

**Reporting.** Write the GO COMPLETE report once, after the last round, and in it add `Fix rounds: {used} of {budget} — failing set {trend}` with the reason the loop stopped (passed, budget spent, not shrinking, no fix task, or stopped). Under `--headless` the OUTCOME.json `detail` carries the same `fix rounds {used}/{budget}, failing set {trend}` clause, so a caller can count the rounds already spent without reading VERIFY.md. A run that passes on a fix round ends as a pass (`done` under `--headless`).

```
## GO COMPLETE

Feature: {name}
Final status: {status}
[With --quick:] Quick run: no per-phase review, verification narrowed to the acceptance criteria.
Phases built: {phasesBuilt}   Review fixes applied: {reviewFixes}
Verify: {PASS | FAIL | INCONCLUSIVE | FAIL (downgraded from {downgradedFrom}) — criteria.passed/criteria.total, bugs by severity}

[If unresolved is non-empty:] Unresolved review findings (marked done anyway, one fix round only — handed to the verifier as mandatory targets):
- {phase}: [{severity}] {file} — {description} → {verifier outcome from VERIFY.md, or "not accounted for in VERIFY.md"}
[If concerns is non-empty:] Build concerns:
- {phase}: {concern}
[If sync is non-null:] Sync with main: {sync.outcome}{ — sync.commit}{ — conflicts left for the verifier: sync.conflicted_files when outcome is conflict-aborted}{ — sync.notes}
[If salvageEvents is non-empty:] Salvage events:
- {agent}: {record} → {adopted | rejected | unknown | no result}
[If unsubstantiated is non-empty:] Unsubstantiated review verdicts: phase {id} approved with no verify re-runs, no builder evidence and no files reviewed.
[If quickSkipped is non-empty:] Review gate off (--quick): no reviewer ran for phase(s) {ids} — the verifier was the only gate.

[If any fix round ran, or a FAIL stopped the run:] Fix rounds: {used} of {budget} — failing set {trend} ({why the loop stopped})
[If verdict PASS/INCONCLUSIVE, without --pr:] Ready to finish — run /ship:finish (or I can run it now).
[If verdict PASS/INCONCLUSIVE, with --pr, after section 7:] PR: {url}   Archived: .planning/archive/{name}   Ledger: moved to Shipped
[If FAIL, including a downgraded verdict:] The last fix phase is pending in PLAN.md. Review it, then /ship:go {name} to continue.
[On any ending short of a PR, with --pr:] Nothing was pushed and no PR was opened. Resume: /ship:go {name} --pr
[If stopped:] Stopped at phase {stopped.phase}. Reason: {stopped.status}{, tasksCompleted/tasksTotal if EXHAUSTED}. Commits landed: {stopped.commits}. Next: {suggested action}.
[If builderRounds is non-empty:] Note: phase {phase} needed {rounds} builder rounds (a task outlived one builder's turn budget).
```

A fix round reports the totals of its own reconcile; the fix-round line carries the history. An `adopted` salvage event is the machinery working: a lost result recovered without a re-run. A `rejected` one means the record did not match this build and the work was redone.

Under `--headless`, the fenced `ship_outcome` block (headless termination rule below) follows the GO COMPLETE report and is the final message's last content.

### Headless termination (every terminal path)

Under `--headless`, EVERY terminal path in this skill — the resolution and `done` routing in sections 1–2, the plan-review terminals in 2a, build stops, verify verdicts, and errors — ends the same way. As the run's LAST act, run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/ship/record.cjs" outcome {name} {outcome} --detail "{one line}"
```

It writes `.planning/features/{name}/OUTCOME.json` per **`ship/docs/headless.md` §4** (the status comes from the settled CONTEXT.md, and `questions_file` is added on `needs-input`) and prints `{ ok, outcome }`. End the final message with a fenced block tagged `ship_outcome` containing that `outcome` object exactly. Keep the detail to plain text with no double quotes, backticks or dollar signs, since it sits inside a quoted shell argument. When no feature was resolved there is no directory to write to: end with the block alone, `outcome` `error`. Interactive runs never write this file.

After a workflow, the outcome word is the reconcile summary's `headlessOutcome`. The whole vocabulary:

| Terminal | Outcome |
|----------|---------|
| Plan review `APPROVED` | not terminal — continue to build |
| Plan review `NEEDS_INPUT` | `needs-input` |
| Plan review `UNRESOLVED` | `unresolved` |
| Plan review `BLOCKED` | `blocked` |
| `stopped`: NEEDS_CONTEXT / EXHAUSTED / CHECKPOINT / INFRASTRUCTURE | `needs-context` / `exhausted` / `checkpoint` / `infrastructure`. For `infrastructure` the `detail` names the transport cause from `stopped.reason` and the `/ship:go {name}` re-run |
| `pass` | `done` |
| `fail` | `verify-fail`, terminal only once section 6b's helper answers `next: stop`; the `detail` carries the rounds used and the failing-set trend |
| `no-verdict` | `error` — the `detail` names the `/ship:go {name}` re-run, which goes straight to verify |
| Unrecoverable skill-level failure (workflow crash, unresolvable feature, a helper's `ok: false`) | `error` |
| Workflow still running at the 2-hour wait ceiling | `error` — call `TaskStop` on the Task ID first, then terminate |

## 7. Finish

Reached with a PASS or INCONCLUSIVE verdict, or when the feature was already `done` at the start.

**Under `--headless`**, skip this section entirely: PASS/INCONCLUSIVE terminates as `done`, with the finish offer suppressed — PR/merge stays human-gated, and the `detail` notes `/ship:finish` is the manual next step.

**Without `--pr`**, offer to run `/ship:finish` (PR/merge/keep is outward-facing — confirm before acting). Do not finish automatically without the user's go-ahead.

**With `--pr`**, the user already authorized the push and the pull request:

1. Run `node "${CLAUDE_PLUGIN_ROOT}/ship/auto-run.cjs" get {name}` and keep `fixRoundsUsed`, `fixRounds` and the `failingSets` trend for the report: the archive deletes the record before the report is written.
2. Run section 1a's **Branch guard** again: the branch may have changed since the run started (a resumed run, a checkout in between). If it fails, stop with the guard's reason. Finish is not invoked and nothing is pushed.
3. Invoke the Skill tool: `ship:finish` with args `{name} --pr`. If VERIFY.md carries INCONCLUSIVE markers (frontmatter `status: INCONCLUSIVE`, or a Stage 1 row with that verdict), the args are `{name} --pr --accept-inconclusive "automatic override by /ship:go --pr: the pull request is the review gate; the inconclusive criteria are listed in the PR body"`. Finish's `## Pull Request Mode` section does the rest: the test suite, the push, the PR, both stamps, the archive move and the ledger row.
4. If finish stops, run the `end` command, and report which step stopped it and that no PR was opened. Otherwise write the GO COMPLETE report with the PR line.

$ARGUMENTS

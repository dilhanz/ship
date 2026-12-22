---
name: plan
description: Use when a feature has been brainstormed and needs a detailed implementation plan with tasks
effort: high
allowed-tools: Read, Write, Edit, Glob, Grep, Agent, WebFetch, AskUserQuestion
argument-hint: "[feature-name]"
---

Create an implementation plan for the active feature.

## Find Active Feature

Feature state is injected by hooks at session start and after compaction — check conversation context for "SHIP ACTIVE FEATURES" or "SHIP FEATURE STATE" blocks first.

1. If `$ARGUMENTS` is provided, use it as the feature name
2. Otherwise, use injected feature state to identify the feature with status `brainstormed` or `planned` (replanning)
3. If no injected state is available, fall back to scanning `.planning/features/*/CONTEXT.md`
4. If multiple candidates exist, list them and pick the most recent
5. If no candidates exist, report that no plannable features were found

## Replan Mode

Before exploring, decide whether this is a fresh plan or a **replan**. Replan mode is on when all three hold:

1. `.planning/features/{name}/PLAN.md` exists, **and**
2. it contains a `## Plan Review` section, **and**
3. that section's latest entry is not approved — it ends in a `### Review {n} — NEEDS-REVISION` block (`/ship:go` wrote the findings and invoked this skill to revise), or its last `### Outcome — {status}` heading is `UNRESOLVED` or `BLOCKED` (or `STUCK`, from an older Ship).

Anything else — no PLAN.md, no review section, or a last verdict of `APPROVED` — is a fresh plan: follow the steps below, starting with **Unfinished plan**.

**Unfinished plan.** When CONTEXT.md's status is `brainstormed` and PLAN.md already exists without a `## Plan Review` section, an earlier session or a compaction interrupted the planning. Read PLAN.md and continue from it: its `## Exploration Summary` and `## Decisions` are findings already paid for, so spot-check the few a task will depend on, explore only what is missing, and never ask the user again about a decision recorded there. Tasks it already lists are a draft: they still go through Steps 5 and 6.

In replan mode, the open findings are the reason the skill was invoked, and the plan is revised around them rather than rewritten:

- **Required inputs.** The open CRITICAL findings are the required inputs to this run: the CRITICAL findings listed in the last `### Review {n} — NEEDS-REVISION` block, or, in a plan an older Ship reviewed, named by the last `### Round n` subsection. Read each one and verify it against the code before acting on it — a finding can be wrong, and a disproved finding is recorded as such, not silently dropped.
- **Surgical edits only.** Keep every task id and **never renumber**. Leave tasks the findings do not name untouched. Revise only what a finding names — files, reference, action, verify, ordering — or add a new task with the next unused id when a finding calls for work no task covers. Exploration is scoped to the findings; do not re-explore the whole surface. Do not rewrite `## Exploration Summary` or `## Decisions` wholesale; append to `## Decisions` when a finding changes one.
- **Never edit CONTEXT.md.** A finding that is really a requirements gap is the user's to settle, not yours: `/ship:go` section 2a says how it is asked.
- **Preserve `## Plan Review` entirely** — every prior `### Review n`, `### Round n` and `### Outcome` block stays as written. Then append a new subsection at the end of the section:

  ```markdown
  ### Round {n} — /ship:plan

  **Findings received:** {count}

  1. [CRITICAL] Task {id} / {file} — {description}
     revised: {what changed}
  2. [CRITICAL] Task {id} / {file} — {description}
     disproved: {evidence from the code}
  ```

  `{n}` is one greater than the highest existing `### Round` number in the section (treat an absent number as 0), so the record never collides with an earlier round. Every finding received gets exactly one `revised:` or `disproved:` line.

Step 7 and the display below carry the replan-mode branches; Step 8 is unchanged.

## Pre-Planning Exploration

Scale exploration to uncertainty — the gate is the output, not the process:

- **Read CONTEXT.md `## Codebase Notes` first, if present.** When the brainstorm already mapped the territory, do not re-explore it — verify with spot-checks only.
- **Read `.planning/verify-checklist.md`, if present.** The verifier fails the feature on every bullet the diff violates. A bullet that bears on this feature is a design constraint: settle it in the `<action>` of the task it governs, rather than leaving it for a fix round after the design is fixed.
- **Small or familiar surface** (about five files or fewer): explore inline with Glob/Read/Grep.
- **Anything larger:** fan out parallel Explore agents — you choose how many and what each investigates. Similar features, architecture, and conventions remain useful lenses, not mandatory slots. Ask each for a short report: `file:line` references, the signatures and contracts the plan will rely on, conventions, and surprises, with no file dumps. Do not read the same surface yourself while they run.

**Protect this conversation's context.** It also has to carry the plan review and the fix rounds, and planning is what fills it.

- After the reports are in, open only the line ranges a task's contract depends on. Never `cat` whole source files or several files in one call.
- Mocks, design files and questions for the user stay in this conversation, because the user approves them here. Open only the screens this feature touches, and each image once.
- **Save as you go.** Once the first findings are in, write `.planning/features/{name}/PLAN.md` with the Step 7 frontmatter, `## Exploration Summary` and `## Decisions`, and extend both sections with Edit as each finding, decision or user answer settles. CONTEXT.md stays at `brainstormed` until Step 8, which is what marks the plan as unfinished. If the conversation is compacted, re-read PLAN.md and continue.

Planning may start only when you know the integration points, the closest existing patterns, and the conventions the new code must follow. All of that belongs in PLAN.md's `## Exploration Summary`.

## Post-Exploration Clarifying Questions

Review the `## Exploration Summary` and CONTEXT.md together. Ask follow-up questions only if ANY of these are true:

- An integration point exists that CONTEXT.md doesn't address
- A critical design decision wasn't settled during brainstorming but is now visible from the code
- A scope conflict exists between CONTEXT.md and actual codebase state
- The exploration revealed patterns that could significantly change the approach

If none apply, skip this step. If questions are warranted, use AskUserQuestion with 1-4 targeted questions informed by exploration findings.

## Plan the Feature

Now create the plan. You have the full exploration findings and CONTEXT.md. Do supplementary Glob/Read calls as needed for specific details.

### Step 1 — Understand the Goal

Extract from CONTEXT.md:
- The problem being solved
- The solution approach
- Acceptance criteria (these become your Must Deliver items)
- Scope boundaries (what's in, what's out)
- Decisions already made
- Open questions (`## Open Questions`, when present) — decisions the brainstorm left for you to settle

### Step 2 — Use Exploration Findings

Use the pre-gathered exploration findings as your codebase understanding. Do supplementary Glob/Read calls only for specific details not covered.

### Step 3 — Research (if needed)

If the feature involves unfamiliar technology, make up to 3 WebFetch calls.

**Research when:** unfamiliar library, new API integration, uncertain config format.
**Skip when:** you're confident about the domain.

### Step 4 — Make Decisions

Document implementation decisions not already in CONTEXT.md. For each, note the rationale.

**Settle every open question.** Each entry under CONTEXT.md `## Open Questions` gets one `## Decisions` line naming the question, the answer, and the rationale. A question you cannot settle from the code or CONTEXT.md goes to the user through the Post-Exploration Clarifying Questions step — it never enters the plan as an open item.

**Decisions travel to the builder.** PLAN.md's `## Decisions` section is copied into every per-task builder's brief, so write each entry to stand on its own in a line or two.

If a decision contradicts CONTEXT.md, flag it explicitly.

### Step 5 — Design Tasks

Write the tasks the feature needs — task count is judgment, not a quota. If the plan exceeds ~12 tasks, split the feature. Each task must:
- Be atomic — one coherent chunk of work
- Have a specific verify command that proves the task is done
- List the exact files that will be created or modified
- Be ordered so each task builds on the previous

**Task XML format:**
```xml
<task id="1" status="pending" depends="(optional: comma-separated task IDs when dependency isn't simply the previous task)">
  <name>Verb phrase describing what is built</name>
  <files>exact/path/to/file.ts, another/path.ts</files>
  <reference>path/to/similar/existing_code.ts:functionName — closest existing pattern to follow</reference>
  <action>Specific implementation instructions at contract altitude. Include: schema shape and field names, HTTP method + path, error behavior at boundaries, integration points. Be concrete enough that the builder can implement the contracts without guessing; internals stay theirs.</action>
  <verify>Runnable command that proves completion. Examples:
    - npm test -- --testPathPattern=auth
    - node -e "require('./src/models/user')"
    - grep -q "export function createUser" src/services/user.ts
  </verify>
</task>
```

**Reference field:** For each task, include a `<reference>` pointing to the closest existing code pattern found during exploration. The builder reads this file first and uses it as a template. Omit only if no analogous code exists in the project.

**Task dependencies:** Use `depends` when a task's dependency isn't simply the previous task (e.g., task 5 depends on tasks 1 and 3 but not 4). Omit when tasks are naturally sequential.

**Writing for the builder — contracts vs internals:** `<action>` specifies the observable, load-bearing contracts — endpoint shapes, schemas and field names, error behavior at boundaries, library choices, integration points — and leaves internals (function names, decomposition, imports, file-internal structure) to the builder. The litmus: would two reasonable implementations differ in a way the user cares about? If yes, decide it in the plan; if no, leave it to the builder.

**Specificity litmus test:** Could a different Claude instance execute this task without asking clarifying questions? If not, add more detail.

| TOO VAGUE | SPECIFIC ENOUGH |
|-----------|-----------------|
| "Add authentication" | "Add JWT auth using jose library, store in httpOnly cookie, 15min expiry. POST /api/auth/login accepts {email, password}, validates with bcrypt against User table, returns 200 + Set-Cookie on success, 401 on failure." |
| "Create the API" | "Create POST /api/projects endpoint in src/routes/projects.ts accepting {name: string, description: string}, validates name length 3-50 chars, inserts via db.projects.create(), returns 201 with project object." |
| "Handle errors" | "Wrap API calls in try/catch in src/services/api.ts. On 4xx/5xx return {error: string}. In src/components/Form.tsx show error via toast notification using existing showToast() from src/utils/toast.ts." |
| "Returns project object" | "Returns 201 with project. On validation: 400 with {error: string}. On duplicate name: 409. On DB error: 500 logged via existing logger." |

**Error path rule:** For tasks at system boundaries (API endpoints, file I/O, DB operations, external APIs), specify error responses in `<action>`: what errors can occur, what status/shape is returned, and whether errors are logged.

**Task ordering:** infrastructure before logic, models before services, services before routes.

**Phasing:** After designing all tasks, assess whether they need phases:
- **≤4 simple tasks:** flat plan, no phases
- **>4 tasks OR complex tasks:** wrap in `<phase>` groups

Phase sizing is judgment-based. General target: 3-5 tasks per phase. Group by natural boundaries: infrastructure → logic → integration → tests.

```xml
<phase id="1" name="Core data models" status="pending">
<task id="1" status="pending">...</task>
<task id="2" status="pending">...</task>
</phase>
```

Phase status: `pending` → `building` → `done`. Task IDs are globally unique across all phases.

**Integration verify:** The last task's `<verify>` must exercise the complete feature path, not just its individual piece. If the feature spans multiple layers (API + UI, or CLI + service), the final verify should test the integrated flow.

**Context-aware phasing:** Each phase should be completable within a single builder context window. If a phase requires reading >15 unique files or has >5 tasks with complex multi-file actions, split it. The builder runs with 60 maxTurns per phase. A phase that outlives that budget is recoverable — a continuation builder resumes from the first pending task — but every handoff loses warm context, so size tasks to avoid it: a task whose action spans many files or a long spec should be split.

### Step 6 — Self-Check

Before writing, verify each check. Fix any issues.

#### 6.1 — Acceptance Criterion Coverage Map

Build an explicit mapping from each acceptance criterion to its implementing task(s):

```
Criterion: "Users can log in" → Task 3 (POST /api/auth/login)
Criterion: "Invalid credentials show error" → Task 3 (401) + Task 5 (toast)
```

**If any criterion has no task mapping, add a task.**

#### 6.2 — Adversarial Review

For each task involving external boundaries (API endpoints, file I/O, DB operations, user input), ask:
- What if this runs twice (idempotency)?
- What if input is null, empty, or malformed?
- What if a dependency (DB, API, file) is unavailable?
- Are there race conditions with concurrent access?
- Any security surface (injection, auth bypass, data exposure)?

Add mitigations to the relevant task's `<action>` if issues are found.

Completeness, wiring, ordering, and phase-coherence judgments belong to the independent plan reviewer. One hard rule stands regardless: every `<verify>` must be a runnable shell command — that rule lives in Step 5's task format, not this checklist.

### Step 7 — Write PLAN.md

**In replan mode, do not Write the template.** Edit `.planning/features/{name}/PLAN.md` in place: revise the tasks the findings name, preserve everything else (including `## Plan Review`), and append the `### Round {n} — /ship:plan` subsection described under Replan Mode.

Otherwise, complete `.planning/features/{name}/PLAN.md` to this template, keeping the `## Exploration Summary` and `## Decisions` entries already saved there:

```markdown
---
feature: "{name}"
goal: "[Goal derived from CONTEXT.md]"
---

## Exploration Summary

**Similar patterns:** [file:line references to closest existing implementations]
**Architecture:** [module boundaries, layers, entry points relevant to this feature]
**Conventions:** [naming, imports, error handling, test patterns]

## Research Notes

[Findings, or "Domain familiar — no research needed"]

## Decisions

- [Decision]: [rationale]

## Must Deliver

- [Outcome statement mapping to acceptance criterion]

## Acceptance Coverage Map

[The mapping from Step 6.1]

---

<task id="1" status="pending">
  <name>...</name>
  <files>...</files>
  <reference>...</reference>
  <action>...</action>
  <verify>...</verify>
</task>

[more tasks...]

## Risk Notes

- [Task N — what could go wrong and what to do]
```

### Step 8 — Update CONTEXT.md Status

Update the `status` field in CONTEXT.md frontmatter to `planned`.

## Display Results

After writing, display:

```
## PLAN READY

Feature: {name}
[In replan mode:] Mode: replan (N findings addressed)
Tasks: [N] [in M phases / flat]
Must Deliver: [N items]
Research: [done / skipped]

[List each task name on its own line, grouped by phase if phased]

Next: /ship:go
```

## What NOT to Do

- **Vague actions.** Never write `<action>Implement the feature</action>`.
- **Scope creep.** Only plan tasks that serve the acceptance criteria.
- **Open contracts.** Never leave a *contract* open — "choose an appropriate library" stays banned (library choice is a contract); pick one and name it. Internals latitude is not an open decision.
- **Verify commands needing a running server without setup.**
- **Discard review findings** — in replan mode they are the input, not noise. Rewriting PLAN.md from the template throws away the `## Plan Review` section the run exists to address.

$ARGUMENTS

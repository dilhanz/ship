# Ship

Ship is a feature-centric development framework for Claude Code. Every piece of work (feature or fix) gets its own directory under `.planning/features/{name}/`. The user drives requirements through a brainstorm, then Claude plans, builds, and verifies.

The history behind each rule lives in `CHANGELOG.md` and git, not here.

## Layout

```
skills/*/SKILL.md       7 skills, one per command
skills/start/references/brainstorm.md   the brainstorm, run inline by /ship:start and /ship:go
agents/*.md             4 agents: plan-reviewer, builder, reviewer, verifier
ship/workflows/         go.workflow.js (build → review → verify)
ship/*.cjs              helpers, each a module and a CLI (see below)
ship/docs/              headless.md (contract for /ship:go --headless), verify-checklist.md
ship/templates/         VERIFY.md template, read by the verifier at runtime
hooks/                  guide (SessionStart), safety-gate (PreToolUse: Bash), post-compact (PostCompact),
                        scan-features (shared helper), hooks.json (registration)
tests/                  node --test suites; tests/helpers/ holds shared harnesses
```

Helpers in `ship/`:

| File | Job |
|------|-----|
| `plan-parse.cjs` | PLAN.md task/phase parser and the `SAFE_TOKEN` identifier rule |
| `plan-tasks.cjs` | lists pending phases and tasks for the go workflow's args |
| `task-brief.cjs` | writes a per-task builder brief |
| `tick.cjs` | marks one task done in PLAN.md |
| `review-package.cjs` | writes one review-package file for a phase's diff range |
| `verify-scratch.cjs` | validates the verifier's scratch record |
| `find-features.cjs` | resolves feature slugs across every git worktree and the archive |
| `finish-record.cjs` | /ship:finish's stamps and the archive + ledger move |
| `auto-run.cjs` | owns a /ship:go run record (`AUTO.json`) and the fix-round rule |
| `record.cjs` | applies a go workflow result to the feature record (`reconcile`) and writes the headless `OUTCOME.json` (`outcome`) |

## Flow

```
/ship:ledger             ordered index of planned features      → .planning/LEDGER.md
/ship:start "idea"       brainstorm only (confirmed before writing) → CONTEXT.md, ledger row, worktree
/ship:plan               explore code, design tasks             → PLAN.md
/ship:go "idea" | slug   brainstorm if new, plan review, build, verify, fix rounds
                                                                → PLAN.md (review appended), REVIEW.md, VERIFY.md
/ship:go … --pr          the same, then /ship:finish --pr: push and open the pull request
/ship:finish             PR, merge, or keep; archive the record
/ship:auto               alias for /ship:go … --pr
/ship:status
```

Status lives in CONTEXT.md frontmatter: `brainstormed` → `planned` → `plan-verified` → `building` → `built` → `done`. A verify FAIL appends fix tasks and sets the status back to `plan-verified`.

```
.planning/features/{name}/   CONTEXT.md, PLAN.md, REVIEW.md, VERIFY.md
.planning/archive/{name}/    finished features, moved by /ship:finish
.planning/LEDGER.md          Now / Next / Someday / Shipped; position is priority
```

## Invariants

- **One commit per task.** Specific files staged, never a bulk `git add`; `git add` and `git commit` are one command. The safety-gate hook enforces the first part.
- **One fix-round rule.** `auto-run.cjs verdict` decides every fix round, interactive and headless: budget, a pending fix task, a shrinking failing set.
- **One execution path.** Plan review, build and verify run only inside the workflows. Without the Workflow tool `/ship:go` stops; there is no manual fallback.
- **Independent review.** Plans and phase diffs are reviewed by a fresh-context agent that did not write them. Reviewers are read-only on source; their one permitted write is a scratch record under `.planning/features/{name}/.review-scratch/`.
- **Honest verdict.** Any open bug at medium or above fails a verify. The go workflow downgrades a PASS or INCONCLUSIVE that still carries one, a failed checklist row, or a failed trial merge.
- **Record writes are code.** After a workflow, `record.cjs reconcile` writes the phase marks, REVIEW.md, the status and a downgrade's fix phase, and `record.cjs outcome` writes `OUTCOME.json`. The go skill reports from the helper's summary and makes none of those writes by hand. A reproduced low is recorded and left open.
- **Only `APPROVED` advances a plan.** The plan gets one independent review, at most one revision in the main session, and one re-review. An incomplete review is never an approval. Every other outcome leaves the feature at `planned`.
- **CONTEXT.md is the user's.** Nothing edits its requirements on a reviewer's say-so.
- **Nothing is pushed without the user's own invocation.** Only `--pr`, typed by the user on `/ship:go` or `/ship:finish` (or `/ship:auto`, its alias), pushes. It pushes only on PASS or INCONCLUSIVE, never on the base branch, never merges, never force-pushes, never opens a draft, and is refused under `--headless`. A file on disk (such as `AUTO.json`) never authorizes a push.
- **Identifiers are plain tokens.** Slugs, phase ids, task ids and commit ids reach shell command lines inside agent prompts. `SAFE_TOKEN` in `ship/plan-parse.cjs` is the one rule; the go workflow script carries an inline copy because it cannot `require()` anything, and `tests/identifier-hygiene.test.js` keeps the copy in step.
- **Structured output is the final action.** Every agent the workflow calls must be told that calling `StructuredOutput` is its last act, on the normal path and on every salvage path. Otherwise the harness throws `subagent completed without calling StructuredOutput`.
- **Helpers degrade, never die.** A helper the go skill reads through a pipe exits 0 with valid JSON and a `warning`; it never calls `process.exit()`.
- **Planning records are checked in by default.** `/ship:finish` commits the archive and the ledger row on the feature branch. A repository opts out by ignoring `.planning/` (this one does); then the archive moves to the main worktree and nothing is committed. `finish-record.cjs` reads the choice from `git check-ignore`, never from a flag.
- **The ledger belongs to the user.** It lives at the main worktree root. Only `/ship:ledger`, `/ship:start` (and `/ship:go` through start's section) and `/ship:finish` write it.
- **The headless contract is an API.** `ship/docs/headless.md` defines `OUTCOME.json` and the outcome vocabulary that external callers rely on. Change it deliberately.
- **Public repository.** Describe fixes generically. Never name the private projects or runs a change came from.

## Development

**No dependencies.** Pure Node.js built-ins only.

**Hooks** are stdin→stdout Node scripts. They must never throw or block: wrap everything in try/catch and exit silently on error.

**Skills** are Markdown with YAML frontmatter (`model`, `allowed-tools`); the body is the prompt. `$ARGUMENTS` and `$0`, `$1`, … are substituted, so a skill body must never contain `$<digit>` (`tests/skill-positional-placeholders.test.js`). Skills are namespaced by the plugin loader as `ship:{name}`; the `name:` field carries no prefix.

**Agents** are invoked by skills and workflows, never directly by users. Frontmatter: `name`, `description`, `tools`, `model`, `maxTurns`, `memory`, `skills`.

**The workflow script** runs in the Workflow engine and cannot `require()`. Tests execute it through `tests/helpers/go-harness.js`.

**Install:** `claude plugin install ship`, or `/plugin marketplace add dilhanz/ship`.

### Testing

Tests execute code: a helper's function or CLI, a hook, or the workflow script through the harness. Do not add a test that asserts on the wording of a skill, an agent, a doc or a script's source; the only file-reading checks are structural (frontmatter, no `$<digit>`, version agreement, CI workflow parity, the `SAFE_TOKEN` copy).

Run the suite as `node --test "tests/*.test.js"` (the exact CI string). Traps on the dev machine (macOS, zsh, Node 25), each of which fakes a failure:

- A bare `node --test tests/` fails with MODULE_NOT_FOUND.
- Judge a run by its exit code. Local Node prints the spec reporter even when piped and CI's Node 22 prints TAP, so grepping a summary line is unreliable. Add `--test-reporter=tap` to parse counts, but never on a `.github/workflows/*.yml` `run:` line: `tests/ci-workflow-parity.test.js` requires `test.yml` and `release.yml` to stay byte-identical.
- `timeout` is not installed. Use `--test-timeout=20000`.
- In zsh, `${PIPESTATUS[0]}` is empty. Redirect to a file and read `$?`.
- A `node --test` spawned from inside a test inherits `NODE_TEST_CONTEXT` and exits 0 with no output. Strip that variable from the child env and assert that real output came back.
- The safety-gate hook refuses any Bash command whose text contains a bulk `git add` form, including heredocs that only mention it. Stage explicit paths, and write prose about the rule with Write or Edit.

### Releasing

The version lives in `ship/VERSION`, `package.json` and `.claude-plugin/plugin.json`, and they must agree. Bump all three plus a `## {version}` CHANGELOG entry in the release PR, then tag `main` after merge:

```bash
git tag -a v5.1.0 -m "v5.1.0 — short description" main && git push origin v5.1.0
```

`.github/workflows/release.yml` checks the tag against the three files, runs the suite, and publishes the matching CHANGELOG section as the GitHub release. It can also be run from the Actions tab for an existing tag.

### Commits

```
<type>(<feature-name>): <description>
```

Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`. The description is imperative, lowercase, no period, under 60 characters. For changes to Ship itself, omit the feature name.

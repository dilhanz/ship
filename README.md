# Ship

A feature-centric development framework for Claude Code.

Every piece of work — feature or fix — gets its own directory with full context, a verified plan, atomic commits, and a real verification gate. You describe the work once; Ship runs the rest.

## Install

```bash
claude plugin install ship
```

Or from the marketplace:

```
/plugin marketplace add dilhanz/ship
```

Zero dependencies, no build step.

## Quick start

```
/ship:go "your idea"        Brainstorm, then plan → plan review → build → verify
/ship:go "your idea" --pr   The same, then push and open the pull request
/ship:finish                PR, merge, or keep — then archive
```

That's the whole loop. The brainstorm is the only step that needs you at the keyboard — it probes until the problem, scope, and testable acceptance criteria are pinned down and confirmed. From there, `/ship:go` takes over. `/ship:start "your idea"` runs the brainstorm alone if you want to stop there.

## /ship:go

One command that drives a feature to verified:

```
/ship:go "your idea"        Start from a new idea
/ship:go <slug>             Continue a ledger row or a feature already in flight
/ship:go <slug> --pr        The same, then push and open the PR
```

It starts from any of three places:

- **A quoted idea** — the same brainstorm as `/ship:start`, with the same confirm-before-writing gate. Nothing is built from requirements you have not confirmed.
- **A ledger row with no folder yet** — brainstormed from the row's one-liner.
- **A feature already in flight** — completed steps are skipped; a feature living in another worktree is entered.

Then it runs what remains:

1. **Plan** — explores the codebase and writes PLAN.md: concrete tasks with exact files, runnable verify commands, and the contracts pinned (schemas, endpoints, error behavior).
2. **Plan review** — an independent reviewer checks every claim in the plan against the real code. Critical findings get one revision and one re-review; a plan still not approved comes back to you. Only an approved plan proceeds to build.
3. **Build** — a builder agent implements each phase: one atomic commit per task, verify command green before every commit. After each phase, a read-only reviewer re-runs the phase's verify commands and reviews the diff; critical findings get one fix round.
4. **Verify** — a verifier checks every acceptance criterion against running code, writes and runs adversarial tests against the actual diff, and records everything in VERIFY.md. PASS means proven, not plausible.
5. **Fix rounds** — on a verify FAIL, fix tasks are written back into the plan, built and verified again: 2 rounds by default (`--fix-rounds 0`–`3`), each one after the first only while the failing set shrinks.

The heavy lifting runs in background workflows, so agent output never floods your conversation. `/ship:go` interrupts you only for a question the plan review or a builder genuinely can't settle itself. Pass `--confirm` to add a "Ready to build?" gate before the build. If a builder runs out of turns mid-phase, a fresh one resumes from the first pending task, and a run survives a context compaction — progress is never lost.

### --pr

Nothing is pushed without `--pr`. With it, a new feature always gets its own `feature/{slug}` worktree, and after the brainstorm is confirmed the only question that can still fire is one the plan review cannot settle itself. How a `--pr` run ends:

- **PASS** — the test suite runs, the branch is pushed, a ready-for-review PR is opened against the base branch, the feature is archived and its ledger row moves to `## Shipped`. The PR URL is in the final report. The PR is the human review gate.
- **INCONCLUSIVE** — the same, and the PR body lists the inconclusive criteria; VERIFY.md records the automatic override.
- **Anything else** — fix rounds spent or not converging, a plan that is not approved after its one revision, a builder stop, a failing test suite at finish, `gh` unavailable, a feature sitting on the base branch: nothing is pushed, no PR is opened, and the report names the reason and the status left behind.

To resume a stopped run, re-run `/ship:go {slug} --pr`.

Typing `--pr` is your authorization for one push and one PR for that feature. It never merges, never force-pushes and never opens a draft. `/ship:auto` is an alias for `/ship:go … --pr`.

**Several terminals, one run each.** Nothing coordinates runs; each one is self-contained in its own worktree, so launching several features is opening several terminals.

**Permission prompts.** Whether `git push` and `gh pr create` raise a permission prompt depends on your Claude Code permission mode, not on Ship. A run you have walked away from waits at that prompt until you answer it.

## The ledger

Ship keeps one ordered index of planned features at `.planning/LEDGER.md`. **Position is priority** — the top line of `## Now` is the next thing to do — so reprioritising is moving a line, in any editor, without telling anything.

```markdown
# Ledger

## Now
- [ ] **worktree-flow** — brainstorm in main, build in worktrees
- [ ] **plan-cache** — reuse exploration across replans

## Next
- [ ] **verify-speed** — make the anti-pattern scan opt-in

## Someday
- [ ] **multi-repo** — features spanning two repos

## Shipped
- [x] kill-pm → .planning/archive/kill-pm/
```

```
/ship:ledger                Show the ledger, annotated with live feature status
/ship:ledger add "idea"     Append a row to ## Next
/ship:ledger <slug> top     Move a row to the top of ## Now
/ship:ledger <slug> someday Park it
/ship:ledger drop <slug>    Remove a row
```

A row holds a slug and a one-liner and nothing else. **Everything about a feature lives in `.planning/features/{slug}/`** — context, plan, review, verification — and status is read live from that folder every time the ledger is displayed, so there is no status cell to drift. A row does not need a folder: an idea can sit under `## Next` indefinitely, and `/ship:start` is what gives it one.

`/ship:start` (or the brainstorm inside `/ship:go`) puts the new feature at the top of `## Now`; `/ship:finish` moves it to `## Shipped` (a `--pr` run performs that step itself). Nothing else writes the file, so the ordering stays yours.

**Brainstorm in main, build in a worktree.** `/ship:start` runs in the main checkout and offers, once CONTEXT.md is written, to create a `feature/{slug}` worktree and move the session into it — carrying the feature directory across so the worktree holds the only copy. The ledger stays behind in the main checkout, where it belongs: it indexes the project, not the branch. `/ship:finish` archives from any lane back to the main root, so history survives `git worktree remove`.

## Feature directory

```
.planning/features/user-auth/
├── CONTEXT.md    Problem, decisions, acceptance criteria, scope
├── PLAN.md       Tasks with inline status tracking
├── REVIEW.md     Per-phase review findings
└── VERIFY.md     Verification report (criteria + bug hunt)
```

Status lives in CONTEXT.md frontmatter: `brainstormed` → `planned` → `plan-verified` → `building` → `built` → `done`. Finished features move to `.planning/archive/`.

Planning records are checked in by default: `/ship:finish` commits the archived record and the ledger row on the feature branch, so the pull request carries them. To keep them out of git, add `.planning/` to `.gitignore`; the archive then moves to the main checkout and nothing is committed.

## All commands

| Command | What it does |
|---------|--------------|
| `/ship:go ["idea" \| slug]` | Brainstorm if new, then plan, build, verify and fix rounds |
| `/ship:go … --pr` | The same, then push and open the pull request, with no further prompts |
| `/ship:auto "idea"` | Alias for `/ship:go … --pr` |
| `/ship:start "idea"` | The brainstorm alone → CONTEXT.md |
| `/ship:ledger [verb]` | Show or reorder the planned-feature ledger |
| `/ship:plan` | Write or revise the plan only → PLAN.md |
| `/ship:finish` | PR / merge / keep, then archive the feature |
| `/ship:status` | All features and where they stand |

## Under the hood

**Four specialized agents**, each with a single job: `ship-plan-reviewer` (read-only plan review), `ship-builder` (task execution with atomic commits), `ship-reviewer` (per-phase diff review), and `ship-verifier` (acceptance criteria + bug hunt, plus a repo verify checklist and a trial merge of main).

**Hooks** keep sessions honest: Ship awareness is injected at session start and after context compaction, and `git add .` is blocked to enforce atomic commits.

---
name: auto
description: Use when you want to take an idea, a ledger row or an in-flight feature all the way to a pull request with no prompts after the brainstorm
effort: medium
allowed-tools: Skill
argument-hint: "[\"idea\" | slug] [--profile <quick|standard|thorough>] [--fix-rounds <n>]"
---

An alias for `/ship:go … --pr`. Invoking `/ship:auto` is the user's own invocation of `--pr`: it authorizes one push and one ready-for-review pull request for this feature, and nothing more.

Invoke the Skill tool with skill `ship:go` and args `$ARGUMENTS --pr`, and follow that skill from there.

---
name: kilo-project-memory
description: >-
  Repository-scoped durable memory workflow for Antigravity. Use when recalling or saving
  architectural decisions, build quirks, environment constraints, corrections, or session digests.
---

# Kilo Project Memory Workflow

Use `kilo_memory_recall` and `kilo_memory_save` (always passing `workspace`) to preserve durable, secret-redacted project context across sessions.

## Recall First

1. Before broad search on tasks involving repo conventions, non-obvious build/test steps, or prior rationale, call `kilo_memory_recall`:
   - `mode: "typed"` with concrete identifiers/nouns for durable facts and corrections.
   - `mode: "digest"` for recent session handoff summaries.
   - `mode: "catalog"` when scanning all stored keys.
2. Verify recalled notes against current source files before acting.

## Save Selectively

Call `kilo_memory_save` when the user asks to remember, update, correct, or forget a repository convention or architecture decision, or after resolving a recurring environment/build gotcha.

- Store **repository and tooling facts only** — never personal user habits (`action: "skip"` if out of scope).
- Keep code identifiers, file paths, and flags verbatim.

# Semantic Change Graphs for Agentic Code Review

**Status:** Draft Spec / Pitch  
**Scope:** Local `/review` vertical slice (2.5 days) + Unified Local / CI / Cloud architecture

---

## 1. Problem Statement: Comprehension Debt

Coding agents have flipped the bottleneck of software engineering from *writing* code to *understanding* it. When an agent touches 25 files and 900 lines in a single turn:

1. **Alphabetical diffs are the wrong abstraction.** `git diff` sorts by filepath, interleaving core behavioral changes with mechanical import ripples, formatting churn, and unrelated edits.
2. **Prose summaries don't build trust.** Asking an LLM to narrate a 900-line diff is "dancing about architecture"—reviewers still have to reverse-engineer the raw diff or blindly rubber-stamp it.
3. **Token waste and noisy agentic reviews.** Running a generalist reviewer (or expensive frontier model) over every hunk burns time and tokens on mechanical echoes while missing high-risk logic deltas.

The goal is not a prettier diff viewer. It is a **harness-level Intermediate Representation (IR)**—a **Semantic Change Graph**—that decomposes any diff into causal structure first, then feeds both human comprehension and specialist review subagents.

---

## 2. Core Thesis & Landscape

### Prior Art (2025–2026)
- **CodeRabbit (*Change Stack* / *Semantic Diff*):** Syntactic + semantic PR graph organized into dependency-ordered cohorts/layers.
- **GitHub Copilot (*Change Groups*):** Intent-based file grouping in GitHub's PR UI.
- **Open-source / Research:** `thepartly/differential` (echo filter / shape hashing + AST dependency graph), `jamesaphoenix/diff-core` (deterministic graph + narrow LLM patch ops), `wyeworks/accountable-review` (comprehension debt + unchanged blast radius), `pridont/jury` (LSP external callers), `diffwalk.dev` (100% hunk coverage), UCSD *CG-Diff* (~40% of real PRs have >50% of changed functions connected by a call graph).

### Documented Failure Modes We Design Around
1. **Narrative Bias Trap (Sentry Warden `#313`):** Grouping an implementation change with its updated tests made a buggy removal look like a "coherent migration," hurting bug-finding recall.  
   → *Fix:* Never pass grouping summaries to adversarial bug-finding subagents as proof of intent. Separate **comprehension** from **verification**.
2. **File-Body Token Explosions (Alibaba `open-code-review#1171`):** Budgeting review groups by diff size fails when small diffs live in huge files that subagents read in full.  
   → *Fix:* Budget groups by `diff + target file size` with automatic per-file fallback; prefer targeted line/symbol reads over full-file reads.
3. **Hallucinated Graph Edges:** Pure-LLM grouping invents relationships and silently drops hunks.  
   → *Fix:* **Graph as fact (deterministic CS), LLM as labeler/ranker.** Enforce a **100% hunk coverage invariant**.
4. **Call-Graph Blind Spots & Node Duplication (UCSD *CG-Diff*):** Pure call graphs miss configs/imports/types, and repeating shared functions across subgraphs disorients reviewers.  
   → *Fix:* Partition hunks (every hunk belongs to exactly one primary node) with explicit cross-reference edges and a first-class bucket for non-symbol/scaffolding changes.

### Kilo's Unfair Advantage: Harness Ownership
Standalone tools (CodeRabbit, GitHub, `diffwalk`) sit *after* the PR is pushed. Kilo owns the coding harness (`packages/plugin/src/effect/plugin.ts`):
- Local, pre-PR fog-clearing via `context.vcs.diff`.
- Zero-cost passive session provenance via `context.session`.
- Closed loop: flagging a bad root decision or drift hunk can directly trigger a scoped fix/revert in the same session.
- One portable IR unifying local `/review`, `REVIEW.md`, CI, and Cloud.

---

## 3. System Architecture (Strict Progressive Enhancement)

The system works on **any** git diff (human edits, teammate PRs, CI) with zero session history, and gets sharper when local harness context is available.

### Layer 1: Deterministic Change Graph (Always On, Zero LLM Tokens)
1. **Hunk Indexer:** Read `context.vcs.diff` (`FileDiff.Info[]`), assign every hunk a stable `hunkId`. Detect file renames/moves (`git diff -M`).
2. **Changed-Symbol Extraction:** Identify definitions/exports/signatures added, modified, or deleted in the diff (lightweight regex/TS/tree-sitter pass).
3. **Symbol-Preserving Echo Filter (Shape Hashing):**
   - Normalize each hunk's `-` and `+` lines separately (strings → `"S"`, numbers → `N`, local identifiers → `I`, collapse whitespace), **preserving changed symbol names verbatim** to prevent `fetchUser` vs `fetchPost` collisions.
   - Hash `(sorted(removed), sorted(added))` into a `shapeClassId`.
   - Repetitive mechanical ripples (e.g., 80 call-site updates) collapse into **1 shape class** deterministically; unique logic edits (`count = 1`) pass through untouched.
4. **Deterministic Causal Edges:** Connect hunks/classes where hunk A defines/renames/deletes symbol `S` and hunk B imports/calls/references `S`.
5. **Unchanged Blast Radius (Optional/Best-Effort):** Grep/LSP lookup for callers of modified/deleted exported symbols *outside* the diff (`"3 external callers in 2 files"`).

### Layer 2: Optional Intent & Provenance Adapters (Additive)
- **Local Kilo Session (Zero-Storage Lazy Derivation):** On `/review`, scan the current session's `edit`/`write` tool calls via `context.session`. Match against final diff hunks using `(filePath, hash(addedLine))` so matches survive line-number shifts across multiple edits. Unmatched hunks are tagged `provenance: "manual"`.
- **CI / PR / Branch:** Commit messages, PR title/description, and `REVIEW.md` populate the same intent context slot.

### Layer 3: Constrained LLM Classification & Dual Consumers
- **Graph Labeling Pass (Fast / Stateless via `context.experimental.generate`):**
  - Input: Shape classes (1 representative hunk per echo class, not all 80), deterministic edges, optional provenance, and `REVIEW.md` rules.
  - Output (strict schema): Assign every class/hunk into **1–5 Root Decisions**, **Mechanical Cascades** (linked to a root), **Scaffolding/Generated**, or **Orphan/Drift** (unattached to any root or intent). Compute risk tier + foundation-first reading order.
  - Hard validation: Reject or auto-assign any output violating **100% hunk coverage**.
- **Consumer A — Human-in-the-Loop Walkthrough:**
  - Renders a structured, collapsible review tour (Roots first → External blast radius → Collapsed mechanical cascades → Flagged drift/orphans), plus a compact dependency DAG overview.
- **Consumer B — Specialist Review Subagents (Token-Efficient Routing):**
  - Routes subgraphs to specialized reviewers (e.g., Security, Performance, Tests, `REVIEW.md` custom policies) instead of sending the whole diff to one generalist.
  - Skips expensive frontier models on verified mechanical echo classes.
  - **Anti-Narrative-Bias Rule:** Adversarial bug-finding subagents receive the *raw hunks + deterministic edges + external caller counts*, **not** the LLM-generated intent summary.
  - Enforces a `diff + file-body` token budget per dispatched group, degrading cleanly to per-file if exceeded.

---

## 4. Draft Data Model (`ChangeGraph` IR)

```ts
export interface ChangeGraph {
  readonly version: 1
  readonly contentHash: string // hash(baseSha, headSha, reviewConfigHash) — enables future caching
  readonly meta: {
    readonly base: string
    readonly head: string
    readonly totalFiles: number
    readonly totalHunks: number
    readonly collapsedHunks: number
  }
  readonly hunks: Record<string, IndexedHunk>
  readonly shapeClasses: Record<string, ShapeClass>
  readonly edges: readonly CausalEdge[]
  readonly nodes: readonly ReviewNode[] // 100% partition of all hunkIds
}

export interface IndexedHunk {
  readonly id: string
  readonly file: string
  readonly oldFile?: string // populated on rename
  readonly oldRange: readonly [number, number]
  readonly newRange: readonly [number, number]
  readonly shapeClassId: string
  readonly symbolsDefined: readonly string[]
  readonly symbolsReferenced: readonly string[]
  readonly provenance:
    | { readonly kind: "session"; readonly sessionId: string; readonly promptIndex: number; readonly promptSummary: string }
    | { readonly kind: "manual" }
    | { readonly kind: "unknown" }
}

export interface ShapeClass {
  readonly id: string
  readonly hunkIds: readonly string[]
  readonly representativeHunkId: string
  readonly isEcho: boolean // true when count >= threshold (e.g. >= 3)
}

export interface CausalEdge {
  readonly fromHunkId: string
  readonly toHunkId: string
  readonly kind: "rename" | "symbol-ref" | "import" | "same-prompt"
  readonly symbol?: string
}

export interface ReviewNode {
  readonly id: string
  readonly role: "root" | "cascade" | "scaffolding" | "orphan"
  readonly parentNodeId?: string // cascades point to their root
  readonly title: string
  readonly risk: "high" | "medium" | "low"
  readonly order: number // foundation-first reading order
  readonly hunkIds: readonly string[]
  readonly externalCallers?: readonly { readonly symbol: string; readonly count: number; readonly files: readonly string[] }[]
  readonly summary: string // shown to humans; withheld from adversarial bug-finding subagents
}
```

---

## 5. `REVIEW.md` & Cross-Surface Unification

Today, `REVIEW.md` is unstructured prose consumed only in Cloud review. With `ChangeGraph` as the shared IR:

- **Local parity:** `/review` reads `REVIEW.md` from the repo root (plus optional user-local overrides).
- **Graph-aware rules:** `REVIEW.md` can express structural review policies, e.g.:
  - *Collapse:* auto-collapse pure rename/import echoes.
  - *Escalate:* require deep security subagent on any `root` node modifying `auth/`, permissions, or exported API signatures.
  - *Drift policy:* flag any `orphan` hunk as a warning/blocker.
- **Local ↔ CI ↔ Cloud:** Because `ChangeGraph` is a pure, content-addressed JSON artifact (`contentHash`), the exact same engine can:
  - Power local `/review` (CLI/TUI/VS Code),
  - Emit a structured PR walkthrough + targeted inline comments in CI,
  - Be cached/shared across surfaces so local and cloud don't recompute identical diffs.

---

## 6. 2.5-Day Execution Plan (Vertical Slice)

**Placement:** Kilo plugin under `packages/kilo-plugin/` (zero upstream core pollution).

### Day 3 Afternoon — Deterministic Core
- [ ] `HunkIndexer`: parse `context.vcs.diff` into `IndexedHunk[]` + rename metadata.
- [ ] `ShapeHasher`: symbol-preserving echo filter collapsing repetitive hunks into `ShapeClass[]`.
- [ ] `EdgeExtractor`: lightweight symbol/import reference edges + external-caller count via ripgrep.
- [ ] Unit tests on fixture diffs (pure rename cascade, logic edit + cascade, mixed drift hunk).

### Day 4 — Provenance, Classification & `REVIEW.md`
- [ ] Lazy `SessionProvenance` adapter reading `context.session` edit calls matched by added-line hashes.
- [ ] Stateless LLM classification pass (`context.experimental.generate`) with strict schema + 100% hunk coverage validator.
- [ ] `REVIEW.md` loader injecting repo-level focus/risk rules into node ranking + subagent routing.
- [ ] Token-budgeted subagent dispatcher (withholding prose summary from bug-finding subagents).

### Day 5 Morning — `/review` Surface & Demo
- [ ] Wire into `/review` output: foundation-first walkthrough (Roots → Blast Radius → Collapsed Cascades → Orphans) + compact ASCII/Mermaid dependency overview.
- [ ] End-to-end demo on a real, messy 15–25 file diff from this repository showing before (raw alphabetical diff) vs. after (fog-free causal graph + token savings).

### Explicitly Out of Scope (Future Horizon)
- Full interactive force-directed graph GUI
- Cross-machine content-addressed graph caching / `git notes` transport
- Full multi-language LSP MCP server integration (use lightweight symbol extraction + ripgrep for v1)

---

## 7. Open Design Questions (Places to Argue Before Coding)

1. **Echo threshold & outlier safety:** If 19 of 20 call sites match a shape class and 1 has an extra hidden logic tweak, the echo filter naturally puts that 19 in the echo class and the 1 outlier in its own `count = 1` class—should we explicitly *highlight* single outliers inside files touched by an echo as high-suspicion?
2. **Symbol extraction strategy for Day 3:** Regex/heuristic (fast, multi-language, zero new deps) vs. TypeScript compiler API / tree-sitter (higher precision, heavier setup)?
3. **Subagent routing in `/review`:** Should `/review` default to **Comprehension Mode** (fast Change Graph walkthrough) with an opt-in `--deep` / subagent verification pass, or always run both?
4. **Local vs. Cloud `REVIEW.md`:** Should local `/review` honor 100% of `REVIEW.md` verbatim, or support a `local` vs `ci` section (since local iteration cares more about comprehension/drift and CI cares more about merge gates)?

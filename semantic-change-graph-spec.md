# Semantic Change Graphs for Agentic Code Review

**Status:** Draft Spec / Pitch  
**Scope:** Local `/review` vertical slice (2.5 days) + Unified Local / CI / Cloud architecture

---

## 1. Problem Statement: Comprehension Debt

Coding agents have flipped the bottleneck of software engineering from _writing_ code to _understanding_ it. When an agent touches 25 files and 900 lines in a single turn:

1. **Alphabetical diffs are the wrong abstraction.** `git diff` sorts by filepath, interleaving core behavioral changes with mechanical import ripples, formatting churn, and unrelated edits.
2. **Prose summaries don't build trust.** Asking an LLM to narrate a 900-line diff is "dancing about architecture"—reviewers still have to reverse-engineer the raw diff or blindly rubber-stamp it.
3. **Token waste and noisy agentic reviews.** Running a generalist reviewer (or expensive frontier model) over every hunk burns time and tokens on mechanical echoes while missing high-risk logic deltas.

The goal is not a prettier diff viewer. It is a **harness-level Intermediate Representation (IR)**—a **Semantic Change Graph**—that decomposes any diff into causal structure first, then feeds both human comprehension and specialist review subagents.

---

## 2. Core Thesis & Landscape

### Core Thesis

**The alpha in agentic code review isn't rubbing a bigger LLM on a raw alphabetical diff—it is building a deterministic, verifiable `ChangeGraph` IR inside the Kilo harness first, and using LLMs only where they actually excel.**

1. **Deterministic CS owns the structural facts:** Hunk indexing, Tree-sitter symbol extraction, `ClusterChanges` def-use edges, symbol-preserving echo compression, and unchanged external callers establish what changed, what depends on what, and what else in the repo is affected—at zero token cost, on any diff.
2. **Harness-native conversation provenance is Kilo's unfair moat:** Post-hoc PR viewers only ever see the final diff. Because Kilo owns the coding harness, we can passively join **session conversation history (`context.session`)** directly to diff hunks—bridging the exact cross-cutting links static analysis can never see (e.g., code + test fixture + config touched in the same prompt) and surfacing true **agent drift** vs. intentional edits vs. manual human edits, at zero extra token or storage cost.
3. **LLMs own judgment, not structure:** A narrow classification pass labels and ranks clusters, while adversarial review subagents fan out **vertically by semantic subgraph**—applying review tracks as lenses and tags—cutting redundant diff reads from `O(6 × diff)` to `O(1 × diff)` without leaking narrative bias into bug-finding.
4. **One harness primitive, every surface:** Because the `ChangeGraph` IR is deterministic, serializable, and decoupled from `/review`'s slash command, the exact same engine upgrades local `/review` today, enables automatic end-of-turn harness checks tomorrow, and unifies local, CI, and cloud reviews on a single representation.

### Prior Art (2025–2026)

- **CodeRabbit (_Change Stack_ / _Semantic Diff_):** Syntactic + semantic PR graph organized into dependency-ordered cohorts/layers.
- **GitHub Copilot (_Change Groups_):** Intent-based file grouping in GitHub's PR UI.
- **Open-source / Research:** `thepartly/differential` (echo filter / shape hashing + AST dependency graph), `jamesaphoenix/diff-core` (deterministic graph + narrow LLM patch ops), `wyeworks/accountable-review` (comprehension debt + unchanged blast radius), `pridont/jury` (LSP external callers), `diffwalk.dev` (100% hunk coverage), UCSD _CG-Diff_ (~40% of real PRs have >50% of changed functions connected by a call graph).

### Documented Failure Modes We Design Around

1. **Narrative Bias Trap (Sentry Warden `#313`):** Grouping an implementation change with its updated tests made a buggy removal look like a "coherent migration," hurting bug-finding recall.  
   → _Fix:_ Never pass grouping summaries to adversarial bug-finding subagents as proof of intent. Separate **comprehension** from **verification**.
2. **File-Body Token Explosions (Alibaba `open-code-review#1171`):** Budgeting review groups by diff size fails when small diffs live in huge files that subagents read in full.  
   → _Fix:_ Budget groups by `diff + target file size` with automatic per-file fallback; prefer targeted line/symbol reads over full-file reads.
3. **Hallucinated Graph Edges:** Pure-LLM grouping invents relationships and silently drops hunks.  
   → _Fix:_ **Graph as fact (deterministic CS), LLM as labeler/ranker.** Enforce a **100% hunk coverage invariant**.
4. **Call-Graph Blind Spots & Node Duplication (UCSD _CG-Diff_):** Pure call graphs miss configs/imports/types, and repeating shared functions across subgraphs disorients reviewers.  
   → _Fix:_ Partition hunks (every hunk belongs to exactly one primary node) with explicit cross-reference edges and a first-class bucket for non-symbol/scaffolding changes.

### Kilo's Unfair Advantage: Harness Ownership

Standalone tools (CodeRabbit, GitHub, `diffwalk`) sit _after_ the PR is pushed. Kilo owns the coding harness (`packages/plugin/src/effect/plugin.ts`):

- Local, pre-PR fog-clearing via `context.vcs.diff`.
- Zero-cost passive session provenance via `context.session`.
- Closed loop: flagging a bad root decision or drift hunk can directly trigger a scoped fix/revert in the same session.
- One portable IR unifying local `/review`, `REVIEW.md`, CI, and Cloud.

---

## 3. System Architecture (Strict Progressive Enhancement)

The system works on **any** git diff (human edits, teammate PRs, CI) with zero session history, and gets sharper when local harness context is available.

### Layer 1: Deterministic Change Graph (Always On, Zero LLM Tokens)

1. **Hunk Indexer:** Parse `FileDiff.Info.patch` from `Scope.patches` using the workspace's `diff` (`parsePatch`) package, assigning every hunk a stable `hunkId` and rename metadata.
2. **AST Symbol Extraction (Tree-sitter):** Reuse Kilo's existing `web-tree-sitter` + `tree-sitter-wasms` loader and 27+ language queries in `packages/kilo-indexing/src/tree-sitter/` to map each hunk's line range to exact symbol definitions/exports modified or deleted and symbols referenced/called. Degrade cleanly to path/scaffolding classification for files without a grammar (`.json`, `.yaml`, lockfiles, etc.).
3. **Symbol-Preserving Echo Filter (Shape Hashing):**
   - Normalize each hunk's `-` and `+` lines separately (strings → `"S"`, numbers → `N`, local identifiers → `I`, collapse whitespace), **preserving AST-extracted changed symbol names verbatim** to prevent `fetchUser` vs `fetchPost` collisions.
   - Hash `(sorted(removed), sorted(added))` into a `shapeClassId`.
   - Repetitive mechanical ripples (e.g., 80 call-site updates) collapse into **1 shape class** deterministically; unique logic edits (`count = 1`) pass through untouched.
4. **Deterministic Causal Edges (`ClusterChanges` 3-rule model):**
   - Keep multiple hunks inside the **same enclosing function/method** atomic (never split one function across unrelated review nodes).
   - Connect `def → use` where hunk A defines/renames/deletes symbol `S` and hunk B imports/calls/references `S`.
   - Connect `use ↔ use` **only for symbols defined within the changeset**—never for external/stdlib/framework calls (e.g., `console.log`, `Effect.gen`), which otherwise collapse the graph into a single hairball under transitive closure.
5. **Unchanged Blast Radius:** Ripgrep lookup for the complete set of callers of modified/deleted symbols _outside_ the diff, stored as first-class external caller nodes linked from the changed hunk.

### Layer 2: Optional Intent & Provenance Adapters (Additive)

- **Local Kilo Session (Zero-Storage Lazy Derivation — Harness Moat):** On `/review`, scan the current session's `edit`/`write` tool calls via `context.session` and join them to final diff hunks using `(filePath, hash(addedLine))` so matches survive line-number shifts across multiple edits. This bridges cross-cutting edits that static def-use analysis can never connect (e.g., code + test fixture + config edited in the same prompt), cleanly separates agent edits from manual human edits (`provenance: "manual"`), and exposes unrequested **agent drift**—all without extra storage or prompt overhead during coding.
- **CI / PR / Branch:** Commit messages, PR title/description, and `REVIEW.md` populate the same intent context slot when no local session history exists.

### Layer 3: Constrained LLM Classification & Dual Consumers

- **Graph Labeling Pass (Fast / Stateless via `context.experimental.generate`):**
  - Input: Shape classes (1 representative hunk per echo class, not all 80), deterministic edges, optional provenance, and `REVIEW.md` rules.
  - Output (strict schema): Assign every class/hunk into **1–5 Root Decisions**, **Mechanical Cascades** (linked to a root), **Scaffolding/Generated**, or **Orphan/Drift** (unattached to any root or intent). Compute risk tier + foundation-first reading order.
  - Hard validation: Reject or auto-assign any output violating **100% hunk coverage**.
- **Consumer A — Primary (Now): `/review` Plugin & Vertical Subgraph Fan-Out:**
  - Plugs directly into `packages/kilo-plugin/src/review/` between `initScope` (`scope.ts`) and `generatePrompt` (`prompt.ts`), replacing `/review`'s current horizontal fan-out (6 fixed tracks × entire flat diff) with **vertical subgraph fan-out**.
  - **Tracks as lenses & tags, not fan-out silos:** Spawn one subagent per coherent high-signal subgraph (root decisions + orphans). Each subagent evaluates its slice across _whichever review tracks actually apply_ (`security`, `performance`, `business logic`, `deploy safety`, `duplication`, `dead code`) plus `REVIEW.md` guidance, and **tags the subgraph** with the concerns it touches (`ClusterChanges`-style tagging). This cuts redundant diff reading from `O(6 × diff)` to `O(1 × diff)` and catches bugs at track intersections.
  - **Echo cascades & scaffolding:** Verified mechanical echo classes are not fanned out to frontier review subagents—one representative hunk + outlier check verifies the pattern; scaffolding/generated files are excluded from bug-finding and kept in the manifest for 100% coverage transparency.
  - **Anti-Narrative-Bias Rule:** Adversarial review subagents receive the _raw hunks + deterministic causal edges + unchanged external callers_, **not** the LLM-generated intent summary.
  - **Body-aware token budgeting:** Enforces a `diff + target file-body` token budget per dispatched subgraph, splitting oversized subgraphs or degrading cleanly to per-file if exceeded.
  - **Trigger-agnostic harness design:** `buildChangeGraph` is decoupled from `/review`'s slash-command handler (`ctx.command.transform`), depending only on `FileDiff.Info[]` and plugin `Context` capabilities (`vcs`, `session`)—so the exact same engine can later run automatically on an end-of-turn harness hook (`ctx.event`), RPC endpoint, or CI runner.
- **Consumer B — Follow-Up (Falls Out of the IR for Free): Human-in-the-Loop Walkthrough UI:**
  - Renders the exact same `ChangeGraph` as a structured, collapsible review tour (Roots first → External blast radius → Collapsed mechanical cascades → Flagged drift/orphans), plus a compact dependency DAG overview. Deferred until the `/review` plugin consumer is solid (or built if time permits).

---

## 4. IR Invariants & Composition Requirements

Rather than locking in speculative types up front, any implementation of the `ChangeGraph` IR must satisfy the following invariants:

### Type Composition & Reuse (Non-Duplication)

- **Compose with existing VCS & review contracts:** Build directly on `FileDiff.Info` (`packages/schema/src/file-diff.ts`), `Vcs.FileStatus` (`packages/schema/src/vcs.ts`), and `Scope` (`packages/kilo-plugin/src/review/scope.ts`). Do not duplicate file status, base-ref metadata, or size tiers that `Scope` already owns.
- **Reuse existing diff & AST infrastructure:** Parse unified patches in `packages/kilo-plugin` via the workspace's existing `diff` (`parsePatch`) package rather than hand-rolling a diff parser or pulling UI/Shiki dependencies into the plugin runtime. Reuse Kilo's existing `web-tree-sitter` + `tree-sitter-wasms` loader and 27+ language queries (`packages/kilo-indexing/src/tree-sitter/`) for multi-language AST symbol extraction, falling back gracefully on non-grammar files. Keep hunk line-range addressing compatible with `@pierre/diffs` (`FileDiffMetadata` / `Hunk`) so future UI consumers (VS Code / webview) render the graph without a translation layer.
- **Graceful fallback when patches are absent:** When `Scope` intentionally omits inline `patches` (`staged`, `unpushed`, `commit`, `pull-request`, `split`, or subdirectory `visible` views), the pipeline must degrade cleanly to `/review`'s existing behavior rather than failing or re-running conflicting git commands.

### Graph Correctness Invariants

- **100% hunk coverage (strict partition):** Every parsed diff hunk must be assigned to **exactly one** primary review node (`root`, `cascade`, `scaffolding`, or `orphan`). No hunk may be silently dropped, and no hunk may be duplicated across primary nodes (shared dependencies are expressed as edges, not duplicate nodes).
- **Deterministic edges are immutable facts (no hairballing):** Causal edges derived by deterministic analysis (file renames, same-function atomicity, `def → use`, in-diff `use ↔ use`, imports, external callers) cannot be invented, deleted, or overwritten by the LLM classification pass. Never connect `use ↔ use` on external/stdlib symbols (prevents transitive-closure collapse). The LLM may only cluster, label, rank, and summarize on top of grounded IDs—bridging the indirect links static analysis cannot see (e.g., regex + test string, config wiring).
- **Precision over recall (never over-collapse):** When in doubt, prefer leaving a hunk uncollapsed over mislabeling it as mechanical noise (`sem-jiff` rule: a missed fold falls back to normal review, whereas a false collapse hides a bug).
- **Symbol-preserving echo compression:** Shape hashing must separate removed and added sides and preserve changed symbol names verbatim so distinct symbol cascades (e.g., `fetchUser` vs. `fetchPost`) cannot hash-collide, while repetitive call-site ripples still collapse into a single echo class.
- **First-class, complete unchanged blast radius:** Unchanged code that calls or depends on modified/deleted symbols must be represented as first-class graph entities (with exact `file`, `line`, referenced `symbol`, and surrounding context snippet) linked from the changed hunk—never buried only in prose. Store the **complete** set of external callers in the IR (high caller count = higher blast radius, and storing hundreds of references is cheap); any sampling or truncation happens strictly at prompt-rendering time, never by dropping graph facts.

### Provenance, Safety & Portability Invariants

- **Zero-storage, drift-resilient provenance:** Local session provenance is derived lazily from `context.session` (no write-side storage ledger) and matched to final diff hunks via `(file, added-line hashes)` so matches survive line-number shifts across multiple edits. Missing or external/human provenance is a normal first-class state, never an error.
- **Anti-narrative-bias isolation:** Human-oriented intent summaries attached to review nodes must be strictly separable from raw hunks, deterministic edges, and external caller references—and **withheld** from adversarial bug-finding subagents.
- **Body-aware token budgeting:** Subgraph dispatch budgets must account for both diff size and target file-body size, degrading cleanly to per-file/per-hunk dispatch when a group would exceed the context threshold.
- **Content-addressed portability:** The IR must be serializable, schema-validated, and keyed by a deterministic content hash of its inputs (diff + active review policy) so local, CI, and cloud surfaces can share or cache the exact same artifact later.

---

## 5. `REVIEW.md` & Cross-Surface Unification

Local `REVIEW.md` loading is already implemented in `/review` (landing on `with-slash-review-from-review-md`). **`REVIEW.md` stays completely graph-agnostic:** authors write normal human/org review guidance without ever needing to know about `ChangeGraph`, node roles, or echo classes.

- **Internal graph policies, external human guidance:** Structuring the diff (collapsing echoes, isolating roots/orphans, surfacing external callers, routing subgraphs) is owned entirely by the review engine. The engine uses `ChangeGraph` internally to apply existing `REVIEW.md` guidance more accurately and cheaply—no new `REVIEW.md` DSL required.
- **Local ↔ CI ↔ Cloud:** Because `ChangeGraph` is a pure, content-addressed JSON artifact (`contentHash`) and `REVIEW.md` remains a single shared contract, the exact same engine can:
  - Power `/review`'s agentic review pipeline locally (CLI/TUI/VS Code),
  - Emit a structured PR walkthrough + targeted inline comments in CI,
  - Be cached/shared across surfaces so local and cloud don't recompute identical diffs.

---

## 6. Execution Plan & Validation Checkpoints (Vertical Slice)

**Placement:** Kilo plugin under `packages/kilo-plugin/src/review/` (zero upstream core pollution). Keep `buildChangeGraph` decoupled from `/review`'s slash-command entrypoint so future end-of-turn harness hooks (`ctx.event`), UI RPCs, and CI can invoke it directly.

### Checkpoint 1 — Deterministic Floor Proof (0 LLM Calls)

- [ ] `HunkIndexer`: parse `Scope.patches` (`FileDiff.Info[]`) via `diff` (`parsePatch`) into indexed hunks + rename metadata.
- [ ] `SymbolExtractor`: wire into `packages/kilo-indexing/src/tree-sitter/` (`web-tree-sitter` + 27+ language queries) to extract per-hunk definitions/references with graceful fallback for non-grammar files.
- [ ] `ShapeHasher`: symbol-preserving echo filter (`thepartly/differential` baseline) collapsing repetitive hunks into shape classes.
- [ ] `EdgeExtractor`: `ClusterChanges` 3-rule edges (same-function atomicity, `def → use`, in-diff `use ↔ use`) + complete unchanged external caller collection via ripgrep.
- [ ] Unit tests on fixture diffs (pure rename cascade, logic edit + cascade, mixed drift hunk, unchanged external callers).
- **Proof gate:** Run on 3 real large commits from this repo and verify concrete echo compression %, clean connected components (zero hairballing), real external callers surfaced, and 100% hunk coverage.

### Checkpoint 2 — Provenance & Graph-Backed `/review` A/B

- [ ] Lazy `SessionProvenance` adapter reading `context.session` edit calls matched by added-line hashes.
- [ ] Stateless LLM classification pass (`context.experimental.generate`) with strict schema + 100% hunk coverage validator.
- [ ] Inject `ChangeGraph` (subgraphs, collapsed echoes, external callers, provenance) into `generatePrompt(args, scope, graph)` alongside existing `REVIEW.md` guidance.
- **Proof gate:** A/B baseline `/review` vs. graph-backed `/review` on the same messy multi-file diff + a known-buggy commit (Sentry Warden recall check). Measure input tokens, latency, and whether external-caller breakage or drift hunks are caught that baseline misses.

### Checkpoint 3 — Vertical Subgraph-Scoped Multi-Subagent Fan-Out & Demo

- [ ] Upgrade `workflow()` / `delegation()` in `prompt.ts` from horizontal 6-track fan-out to **vertical subgraph fan-out** (1 subagent per high-signal subgraph, tracks applied as evaluation lenses & tags, body-aware token budgets, prose summary withheld from bug-finding subagents).
- [ ] Lead synthesis deduplicates across subgraphs, verifies exact line anchors, and reports findings grouped by causal root + track tags.
- [ ] Capture final before/after demo transcript + token/latency/signal delta on a real 15–25 file diff from this repository.
- [ ] _Stretch (if time permits):_ Render the human-facing foundation-first walkthrough view directly from the same `ChangeGraph`.

### Explicitly Out of Scope (Future Horizon)

- End-of-turn automatic harness review hook (`ctx.event` auto-trigger on large turns or detected drift)
- Dedicated interactive human-in-the-loop walkthrough / force-directed graph GUI
- Intra-file semantic noise pre-filtering (e.g., `@plannotator/sem-jiff` for Prettier/move/extract folding; stacks cleanly ahead of `ChangeGraph` later)
- Cross-machine content-addressed graph caching / `git notes` transport
- Full multi-language LSP MCP server integration (use existing `packages/kilo-indexing` tree-sitter + ripgrep for v1)

---

## 7. Design Decisions & Remaining Open Calls

### Resolved Decisions

1. **Echo filter & symbol extraction baseline:** Do not spend innovation budget reinventing these—adopt `thepartly/differential`'s echo filter (shape hashing) and AST/symbol-extraction approach as our baseline, backed by Kilo's existing `packages/kilo-indexing/src/tree-sitter/`.
2. **`REVIEW.md` stays graph-agnostic:** `REVIEW.md` has zero awareness of `ChangeGraph`. Graph structuring and routing policies live strictly inside the review engine implementation; `REVIEW.md` remains plain human/org review guidance shared identically across local, CI, and cloud.
3. **Store all external callers in the IR:** Do not cap external callers in the graph—a symbol with 200 unchanged callers is _more_ important, not less, and storing 200 reference records is negligible. Apply any display/token windowing only when rendering prompts for subagents.
4. **Vertical subgraph fan-out (tracks as lenses & tags):** Replace `/review`'s horizontal 6-track × whole-diff fan-out with vertical fan-out per semantic subgraph. Each subgraph subagent evaluates all applicable review tracks for its slice and tags the subgraph with the concerns it touches (`ClusterChanges`-style), cutting redundant diff reads from `O(6 × diff)` to `O(1 × diff)` and catching cross-track bugs.

### Open (To Settle at Implementation Time)

1. **Small-diff & oversized-subgraph thresholds:** Exact cutoffs for when a tiny `small`-tier diff bypasses subagent fan-out, and how an oversized single subgraph splits under the body-aware token budget (or triggers an extra dedicated deep security pass).

---

## 8. Prior Art & Reading List

### Commercial Products

- **CodeRabbit Change Stack / Semantic Diff:**
  - https://www.coderabbit.ai/blog/introducing-semantic-diff
  - https://www.coderabbit.ai/blog/coderabbit-review-reads-a-pr-how-author-would-explain-it
  - https://www.coderabbit.ai/blog/explainable-reviews-coderabbit-review-context-engine
  - https://docs.coderabbit.ai/change-stack
- **GitHub Copilot Change Groups:** https://github.blog/changelog/2025-10-28-grouping-changes-in-a-pull-request-with-copilot-in-public-preview/
- **SemanticDiff (Sysmagine):** https://semanticdiff.com/

### Open-Source Tools

- **`thepartly/differential`** (echo filter / shape hashing + AST dependency graph): https://github.com/thepartly/differential
- **`jamesaphoenix/diff-core`** (deterministic graph + narrow LLM patch layer): https://github.com/jamesaphoenix/diff-core & https://understandingdata.com/posts/optimising-diffcore-semantic-grouping
- **`wyeworks/accountable-review`** (comprehension debt + unchanged code whose meaning changed): https://github.com/wyeworks/accountable-review
- **`pridont/jury`** (LSP "uses outside this change" + reading order): https://github.com/pridont/jury
- **`diffwalk.dev`** (100% hunk coverage invariant): https://diffwalk.dev/
- **`plannotator/sem-jiff`** (tree-sitter semantic diff operations): https://github.com/plannotator/sem-jiff
- **`alankyshum/semantic-diff`** (CLI semantic diff grouping): https://github.com/alankyshum/semantic-diff
- **Trail of Bits `review-walkthrough` skill:** https://trailofbits.com/skills/review-walkthrough

### Production Post-Mortems & Research Papers

- **Sentry Warden `#313`** (Narrative Bias Trap — semantic chunking hurting bug recall): https://github.com/getsentry/warden/issues/313
- **Alibaba `open-code-review#1171`** (File-body token explosion in grouped reviews): https://github.com/alibaba/open-code-review/issues/1171
- **UCSD _CG-Diff_** (Organizing code changes around call graphs, Sept 2026): https://arxiv.org/html/2609.32057v1
- **_Beyond Summaries_** (Structure-aware labeling of diff hunks with LLMs, 2026): https://arxiv.org/html/2605.26100
- **Microsoft Research _ClusterChanges_** (Classic foundational paper, 2015): https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/barnett2015hdh.pdf

--

1. The Problem
2. Why Now
   2a. What is Not Now
3. Skeleton

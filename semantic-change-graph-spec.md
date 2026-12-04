# Semantic Change Graphs for Agentic Code Review

**Status:** Implemented & Dogfooded — Layer 1, Layer 2 (`SessionProvenance`), Track 1 (Structured Tools), and Track 2 (`/autoreview`) shipped (109 passing tests)  
**Scope:** Local `/review` + `/autoreview` vertical slice + Unified Local / CI / Cloud architecture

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

### Layer 1: Deterministic Change Graph (Always On, Zero LLM Tokens) — _Implemented_

1. **Hunk Indexer (`graph.ts`):** Parse `FileDiff.Info.patch` from `Scope.patches` using the workspace's `diff` (`parsePatch`) package, assigning every hunk a stable `hunkId`, `removed`/`added` lines, deletion-only range metadata, and `rename from` detection. Changed files with zero parsed hunks (e.g., binaries, mode-only edits) are preserved as `unindexed-files` so nothing is dropped.
2. **AST Symbol Extraction (Tree-sitter — `graph.ts` + `languageParser.ts`):** Reuse Kilo's existing `web-tree-sitter` + `tree-sitter-wasms` loader (`packages/kilo-indexing/src/tree-sitter/languageParser.ts`) with `SupportedGrammarExtension` as the single Effect-Schema source of truth (36 extensions). Maps each hunk to top-level/class-member definitions (filtering nested local arrows/helpers via `isNestedInsideFunctionBody`), detects exported symbols (`export_statement` ancestor check), parses `hunk.removed` to capture deleted functions/files, and extracts AST identifier references. Degrades cleanly on non-grammar files.
3. **Symbol-Preserving Echo Filter (`graph.ts`):**
   - Uses Tree-sitter AST leaf normalization (strings → `"S"`, numbers → `N`, local identifiers → `I`, keywords/operators and AST-extracted changed symbol names preserved verbatim with zero hardcoded keyword list), falling back to `>= 4`-char lexical normalization on non-grammar files.
   - Hashes `(sorted(removed), sorted(added))` into a `shapeClassId`; marks classes with `>= 3` identical hunks as `isEcho` (precision over recall).
4. **Deterministic Causal Edges & Orphan Coalescing (`graph.ts`):**
   - `ClusterChanges` 3-rule model: **same enclosing function** stays atomic (`same-function`), `def → use` links changed definitions to references (`def-use`), and `use ↔ use` connects call sites **only for symbols defined within the diff** (never external/stdlib calls).
   - File rename edges (`rename`) link renamed modules to import-update hunks.
   - **By-file symbol-less orphan coalescing (`same-file`):** Unconnected hunks with no defined/enclosing symbol (Markdown, JSON, comments, top-of-file imports) coalesce per file—and fold into a file's single connected component when unambiguous—without ever merging two distinct connected components or two distinct functions in the same file.
5. **Unchanged Blast Radius (`graph-callers.ts`):** Queries `@opencode/core`'s managed `Ripgrep.Service` (auto-provisions ripgrep if missing from `PATH`) in chunked multi-symbol scans (`20` symbols/scan, `concurrency: 4`, `5s` timeout), then verifies every candidate with Tree-sitter (`verifyCallersWithTreeSitter`: AST identifier check + AST import linkage check) to eliminate comments, strings, and unrelated package collisions. Stores the complete verified set as first-class `ExternalCaller` nodes.

### Layer 2: Optional Intent & Provenance Adapters (Additive) — _Implemented (`graph-provenance.ts`)_

- **Local Kilo Session (Zero-Storage Lazy Derivation — Harness Moat):** On `/review`, lazily reads `ctx.session.context({ sessionID })`, decodes completed `edit` / `write` / `patch` tool calls through the tagged-union `FileToolCall` Effect Schema (`exhaustive switch`), and joins them to final diff hunks via `(relativeFile, hash(trimmedAddedLine))` (with `snapshot.files` fallback) so attribution survives line shifts across multiple edits. Tags agent-authored hunks `[P1]` / `[P2]` and human edits `[manual]`, emitting a factual `session-prompts` legend while degrading cleanly to `{}` when no session history exists (CI/PRs).
- **CI / PR / Branch:** Commit messages, PR title/description, and `REVIEW.md` populate the same intent context slot when no local session history exists.

### Layer 3: Dispatch Packing, Structured Tool I/O & Consumers

- **Consumer A — Primary (Implemented): `/review` Plugin & Vertical Batch Fan-Out (`index.ts`, `graph-format.ts`, `prompt.ts`):**
  - Plugs into `packages/kilo-plugin/src/review/` between `initScope` and `generatePrompt` (skipped on `--quick`; surfaces defects via `Effect.catchCause` error toast; falls back cleanly to per-track prompts when `Scope` omits `patches`).
  - **Locality-aware bin-packing + wave concurrency:** `packReviewBatches(graph, { targetChars })` packs small same-directory/same-file components into vertical `ReviewBatch`es up to `targetChars` (`12_000` default; `computeBatchTargetChars` clamps to `4_000..12_000` for smaller sub-agent context windows) and isolates pure-echo components into a `[PURE-ECHO]` batch. Concurrency is bounded separately: `MAX_CONCURRENT_BATCHES = 16` (`KiloReviewRpc.DEFAULT_PARALLELISM`), overridable per run via `/review --parallelism`, then stored `review/parallelism`, then `review.parallelism` config, then the default (no forced merging past `targetChars`).
  - **Tracks as lenses & tags:** Normal graph-backed reviews spawn 1 subagent per batch evaluating all applicable tracks (`ReviewTrack.literals`, single source of truth) as lenses and tagging each finding with its `track` (cutting redundant reads from `O(6 × diff)` to `O(1 × diff)`). Small-tier single-batch changes skip sub-agents; `--deep` runs per-track × batch waves.
  - **Anti-Narrative-Bias Rule:** `<change-graph>` emits only deterministic structural facts (batches, hunks, echo classes, causal edges, verified external callers, `unindexed-files`, factual prompt attribution)—no LLM prose intent summary.
  - **Trigger-agnostic design:** `buildChangeGraph` is decoupled from `/review`'s slash-command handler (`ctx.command.transform`), depending only on `FileDiff.Info[]` and Effect services (`Ripgrep.Service`).
- **Track 1 — Implemented: Tool-Mediated Structured I/O (`graph-tools.ts`, `index.ts`):**
  - Lazy-loaded via `ctx.tool.transform` + `ctx.tool.reload()` only when `reviewStore.hasRuns()` (zero schema-token overhead on normal coding turns).
  - **`review_get_batch`:** Returns a batch's exact parsed hunks (`id`, `file`, `lineRange`, `removed`, `added`, `edges`, `provenance`) directly from `reviewStore` in 1 in-memory call—eliminating redundant per-subagent `git diff` shell calls, and returning only the 1 representative hunk + echo locations for `[PURE-ECHO]` batches. Pass `includeLarge: true` to read the removed/added lines of a hunk omitted as `large-hunk` (bounded per side), which is the only way to see the removed side of a deleted file. Sub-agents reserve `read` strictly for surrounding file context outside a hunk.
  - **`review_get_callers`:** Paginated, filterable pull tool (`symbol`, `batchId`, `offset`, `limit`) for truncated external callers.
  - **`review_submit_batch`:** Validates `batchId`, `targetId` (`hunkId` or `externalCallerId`), `file`, **line range / exact caller line**, and `confidence (1..100)` against the live `ChangeGraph`, rejecting hallucinated anchors with valid-ID lists.
  - **`review_get_results`:** Returns merged, deduplicated, severity-sorted (`CRITICAL` → `WARNING` → `SUGGESTION`) findings + batch tags/risk + coverage (`submittedBatches` / `missingBatches`).
- **Track 2 — Implemented: Opt-In Agent-in-the-Loop Auto-Review Cycle (`autoreview.ts`, `index.ts`):**
  - Opt-in toggle command `/autoreview --enable` / `--disable` / `--status` / `--cancel` / `--model <provider/model[#variant] | default>` / `--parallelism <1-64 | default>` / `--help`, parsed into `AutoReviewAction` (`autoreview.ts`) and persisted in `ctx.storage` through `settings.ts`: `autoreview/enabled` (`EnabledConfig`), `autoreview/model`, `review/model`, and `review/parallelism`.
  - Background `ctx.event.subscribe({ types: ["session.execution.succeeded", "session.deleted"] })` watcher triggers on clean root-session turn completions (skips sub-agents via `session.parentID` and user interrupts), skips unchanged `contentHash` diffs, resets cycle count on new human prompts, and hard-caps at `MAX_AUTOREVIEW_CYCLES = 2` before escalating to the user.
  - Injects the review turn via `ctx.session.synthetic({ sessionID, text, description: "Auto-review cycle X/2", delivery: "queue" })` + info toast, reusing `ChangeGraph` + Track 1 structured tools and filtering strictly to high-confidence **`CRITICAL` and `WARNING`** findings (ignoring `SUGGESTION`s; never calling the `question` tool). Scope is narrowed to the current agent execution via Layer 2 `SessionProvenance` (`extractCurrentTurnTouchedFiles` + `narrowUncommittedScope`), so stale uncommitted changes are never re-reviewed.
- **Consumer B — Follow-Up (Falls Out of the IR for Free): Human-in-the-Loop Walkthrough UI:**
  - Renders the exact same `ChangeGraph` + typed `ReviewFinding[]` natively on `@pierre/diffs` in VS Code / webview (Roots first → External blast radius → Collapsed echoes → Flagged drift/orphans).

---

## 4. IR Invariants & Composition Requirements

Rather than locking in speculative types up front, any implementation of the `ChangeGraph` IR must satisfy the following invariants:

### Type Composition & Reuse (Non-Duplication)

- **Effect Schemas & composition (non-duplication):** Express all IR contracts and closed literal sets as Effect Schemas (`Schema.Struct`, `Schema.Literals`, `Schema.is`), composing directly from `FileDiff.Info.fields` (`packages/schema/src/file-diff.ts`), `Vcs.FileStatus` (`packages/schema/src/vcs.ts`), `Scope` (`packages/kilo-plugin/src/review/scope.ts`), and `SupportedGrammarExtension` (`packages/kilo-indexing/src/tree-sitter/languageParser.ts`). Only introduce new types when strictly required.
- **Reuse existing diff, AST & ripgrep infrastructure:** Parse unified patches via workspace `diff` (`parsePatch`), extract AST symbols via `packages/kilo-indexing/src/tree-sitter/`, and search external callers via `@opencode/core`'s managed `Ripgrep.Service` (zero `PATH` assumption). Keep hunk line-range addressing compatible with `@pierre/diffs` (`FileDiffMetadata` / `Hunk`) for future UI consumers.
- **Graceful fallback when patches are absent:** When `Scope` intentionally omits inline `patches` (`staged`, `unpushed`, `commit`, `pull-request`, `split`, or subdirectory `visible` views), or on `--quick`, the pipeline degrades cleanly to `/review`'s existing behavior.

### Graph Correctness Invariants

- **100% hunk coverage (strict partition):** Every parsed diff hunk must be assigned to **exactly one** primary review node (`root`, `cascade`, `scaffolding`, or `orphan`). No hunk may be silently dropped, and no hunk may be duplicated across primary nodes (shared dependencies are expressed as edges, not duplicate nodes).
- **Deterministic edges are immutable facts (no hairballing):** Causal edges derived by deterministic analysis (file renames, same-function atomicity, `def → use`, in-diff `use ↔ use`, imports, external callers) cannot be invented, deleted, or overwritten by the LLM classification pass. Never connect `use ↔ use` on external/stdlib symbols (prevents transitive-closure collapse). The LLM may only cluster, label, rank, and summarize on top of grounded IDs—bridging the indirect links static analysis cannot see (e.g., regex + test string, config wiring).
- **Precision over recall (never over-collapse):** When in doubt, prefer leaving a hunk uncollapsed over mislabeling it as mechanical noise (`sem-jiff` rule: a missed fold falls back to normal review, whereas a false collapse hides a bug).
- **Symbol-preserving echo compression:** Shape hashing must separate removed and added sides and preserve changed symbol names verbatim so distinct symbol cascades (e.g., `fetchUser` vs. `fetchPost`) cannot hash-collide, while repetitive call-site ripples still collapse into a single echo class.
- **First-class, complete unchanged blast radius:** Unchanged code that calls or depends on modified/deleted symbols must be represented as first-class graph entities (with exact `file`, `line`, referenced `symbol`, and surrounding context snippet) linked from the changed hunk—never buried only in prose. Store the **complete** set of external callers in the IR (high caller count = higher blast radius, and storing hundreds of references is cheap); any sampling or truncation happens strictly at prompt-rendering time, never by dropping graph facts.

### Provenance, Safety & Portability Invariants

- **Zero-storage, drift-resilient provenance:** Local session provenance is derived lazily from `context.session` (no write-side storage ledger) and matched to final diff hunks via `(file, added-line hashes)` so matches survive line-number shifts across multiple edits. Missing or external/human provenance is a normal first-class state, never an error.
- **Anti-narrative-bias isolation:** Human-oriented intent summaries attached to review nodes must be strictly separable from raw hunks, deterministic edges, and external caller references—and **withheld** from adversarial bug-finding subagents.
- **Batch size vs. concurrency separation:** Batch size (`targetChars`, default `12_000`, computed by `computeBatchTargetChars` with a `4_000..12_000` clamp for smaller context windows) protects sub-agent attention quality; sub-agent concurrency (`MAX_CONCURRENT_BATCHES = 16`, user-configurable) is bounded separately via parallel waves rather than force-merging batches past `targetChars`. Oversized single components are split deterministically (`splitOversizedComponent` / `packByBudget` in `packReviewBatches`); full file-body size accounting remains to be added on top of this budget.
- **Content-addressed portability:** The IR must be serializable, schema-validated, and keyed by a deterministic content hash of its diff inputs (`file:status:patch`) so local, CI, and cloud surfaces can share or cache the same artifact later. The hash does not include `REVIEW.md` or track policy yet: a policy-keyed cache key must add that dimension before results are reused across different review policies.

---

## 5. `REVIEW.md` & Cross-Surface Unification

Local `REVIEW.md` loading is already implemented in `/review` (landing on `with-slash-review-from-review-md`). **`REVIEW.md` stays completely graph-agnostic:** authors write normal human/org review guidance without ever needing to know about `ChangeGraph`, node roles, or echo classes.

- **Internal graph policies, external human guidance:** Structuring the diff (collapsing echoes, isolating roots/orphans, surfacing external callers, routing subgraphs) is owned entirely by the review engine. The engine uses `ChangeGraph` internally to apply existing `REVIEW.md` guidance more accurately and cheaply—no new `REVIEW.md` DSL required.
- **Local ↔ CI ↔ Cloud:** Because `ChangeGraph` is a pure, content-addressed JSON artifact (`contentHash`) and `REVIEW.md` remains a single shared contract, the exact same engine can:
  - Power `/review`'s agentic review pipeline locally (CLI/TUI/VS Code),
  - Emit a structured PR walkthrough + targeted inline comments in CI,
  - Be cached/shared across surfaces so local and cloud don't recompute identical diffs.

---

## 6. Current Status: Done, Outstanding & What's Next

**Placement:** Kilo plugin under `packages/kilo-plugin/src/review/` + single-source-of-truth grammar export in `packages/kilo-indexing/src/tree-sitter/languageParser.ts` (zero upstream core pollution).

### Done (Implemented, Dogfooded & Verified)

- [x] **Single-source-of-truth Tree-sitter export (`packages/kilo-indexing/src/tree-sitter/languageParser.ts`):** Refactored language switch into `GRAMMAR_SPECS` + Effect Schema `SupportedGrammarExtension` & `isSupportedGrammarExtension`.
- [x] **Deterministic Layer 1 Core (`packages/kilo-plugin/src/review/graph.ts`):**
  - `indexHunks` (`diff` `parsePatch` + `rename from`),
  - AST symbol extraction (top-level/class-member filtering, export detection, deleted-function/deleted-file parsing),
  - Tree-sitter AST leaf shape normalization (zero hardcoded keyword list) + lexical fallback (`ECHO_THRESHOLD = 3`),
  - `ClusterChanges` 3-rule edges (`same-function`, `def-use`, in-diff `use-use`), `rename` edges, and symbol-less by-file orphan coalescing (`same-file`),
  - 100% hunk partition into `GraphComponent[]`, all contracts expressed as Effect Schemas composing `FileDiff.Info.fields`.
- [x] **AST-Verified External Callers (`packages/kilo-plugin/src/review/graph-callers.ts`):** Managed `@opencode/core` `Ripgrep.Service` (chunked `20` symbols/scan, `concurrency: 4`, `5s` timeout) + Tree-sitter AST identifier & import verification (cut real-commit false positives from `10,908 → 132` on PR #16693 and `6/6` exact callers on this branch).
- [x] **Vertical Batch Packing & `/review` Integration (`graph-format.ts`, `index.ts`, `prompt.ts`):**
  - Locality-aware `packReviewBatches(graph, { targetChars })` + wave concurrency (`MAX_CONCURRENT_BATCHES = 16`, configurable),
  - Deterministic oversized single-component splitting via **language-agnostic topological foundation-vs-sink peeling** (zero path regexes: foundation hunks with outgoing `def-use`/`rename`/`external-caller` edges → pure-sink leaf hunks → pure-echo hunks, then file-locality and oversized single-file `packByBudget` splitting),
  - Pure-echo batch isolation, deletion-only hunk ranges, `unindexed-files` reporting, per-batch external-caller routing via shared `indexCallersByHunk`,
  - `--quick` graph skip, `small`-tier single-batch bypass, `--deep` per-track × batch waves, `Effect.catchCause` error toast,
  - Live dogfooding via `bun dev` `/review` caught and fixed real issues across every milestone.
- [x] **Layer 2 — Lazy `SessionProvenance` (`packages/kilo-plugin/src/review/graph-provenance.ts`):** Tagged-union `HunkProvenance` & `FileToolCall` Effect Schemas, exhaustive `switch` narrowing across `SessionMessage.Info` / `AssistantContent` / `ToolState`, line-shift-resilient `(file, hash(addedLine))` matching + `snapshot.files` fallback, `session-prompts` legend + `[P1]` / `[manual]` tags in `<change-graph>`.
- [x] **Track 1 — Tool-Mediated Structured I/O (`packages/kilo-plugin/src/review/graph-tools.ts`):** Lazy-loaded `review_get_batch` (in-memory batch hunks, with `includeLarge` for oversized/deleted hunks), `review_get_callers`, `review_submit_batch` (with `hunkId`/`externalCallerId`, file, line-range, and confidence validation), and `review_get_results` (deduplication, severity sorting, batch coverage), backed by LRU `createReviewStore()` and single-source-of-truth `ReviewTrack.literals`.
- [x] **Track 2 — Opt-In `/autoreview` Cycle (`packages/kilo-plugin/src/review/autoreview.ts`):** `/autoreview --enable` / `--disable` / `--status` persisted in `ctx.storage`, durable `session.execution.succeeded` root-session watcher, `ctx.session.synthetic` + toast injection, `createAutoReviewTracker` (unchanged-hash skip, 2-cycle cap, human-prompt reset), and `generateAutoReviewPrompt` (`CRITICAL`/`WARNING` only), red-green integration tested.
- [x] **Verification:** `bun typecheck` (0 errors), `bun test test/review*.test.ts` (**109 pass, 0 fail** across 9 files, 692 assertions), `bun script/kilocode/metrics/check.ts` (0 regressions).

### Outstanding (Pre-Demo Polish)

- [x] **Scope `/autoreview` strictly to current-execution changes:** Implemented via `extractCurrentTurnTouchedFiles` (`graph-provenance.ts`) + `narrowUncommittedScope` (`autoreview.ts`) — filters `scope.patches` strictly to files touched since the latest human prompt, skipping stale uncommitted files and read-only turns.
- [x] **In-memory batch diff pull (`review_get_batch`):** Implemented in `graph-tools.ts` + wired into `prompt.ts` — returns parsed batch hunks (and representative-only lines + `echoOf` pointers for mechanical echo classes) directly from `reviewStore`, eliminating redundant per-subagent `git diff` shell calls.
- [x] **Model-aware downward scaling helper (`computeBatchTargetChars`):** Implemented in `graph-format.ts` (clamped `4_000..12_000`); remaining follow-up is wiring the active sub-agent model's context limit from `ctx.model`.
- [ ] **Formal A/B Proof & Recall Benchmark:** Capture concrete before/after token, latency, and findings deltas on a real 15–25 file diff + a known-buggy commit (Sentry Warden recall check) for the demo & PR `## Proof`.
- [ ] **File-body size accounting:** Extend `packReviewBatches` budget estimation from diff chars alone to include unique target file-body sizes.

### Adjacent Cross-Client Design Problem: Review Model Configuration & Fallback Policy

`/review` and `/autoreview` need configurable model selection with an explicit fallback chain (**`/autoreview` model → `/review` model → active session model**). While `ConfigModel.Selection` already exists in `packages/schema/src/config/{command,agent,experimental}.ts` for static `kilo.json` config, the server-side policy already lives in `resolveReviewModel` (`packages/kilo-plugin/src/review/graph-runner.ts`: user `autoreview/model` → user `review/model` → `agents.autoreview.model` → `agents.review.model` → `agents.title.model` → `Model.Service.small`, each validated against `Model.Service.available()` with logged fallback). What is still missing is the reusable cross-client affordance and its validation/notice behavior; extend the existing policy instead of adding a second one. Those gaps are the client representation of a feature-scoped model (CLI/TUI, VS Code, and Desktop) and the notice behavior for the two failure surfaces:

1. **Client affordance outside the main prompt picker:** Reusable UI/CLI affordance for picking a feature-scoped model (e.g., review / autoreview) without hijacking the main prompt input's model selector.
2. **Missing or expired provider authentication:** Deterministic policy when a configured model's provider has no valid auth (explicit notice + fallback vs. hard fail).
3. **Removed or unavailable model IDs:** Deterministic validation and fallback when an authenticated provider no longer offers the configured model ID.

### Future Horizon

- [ ] Human-in-the-loop walkthrough UI rendered natively on `@pierre/diffs` (VS Code / webview)
- [ ] Intra-file semantic noise pre-filtering (`@plannotator/sem-jiff` for Prettier/move/extract folding)
- [ ] Cross-machine content-addressed graph caching / `git notes` transport
- [ ] Full multi-language LSP integration

---

## 7. Design Decisions & Remaining Open Calls

### Resolved Decisions

1. **Echo filter & symbol extraction baseline:** Adopt `thepartly/differential`'s echo filter + AST symbol extraction, backed by Kilo's `packages/kilo-indexing/src/tree-sitter/` (`SupportedGrammarExtension` single source of truth) and Tree-sitter AST leaf normalization (zero hardcoded keyword list).
2. **`REVIEW.md` stays graph-agnostic:** `REVIEW.md` has zero awareness of `ChangeGraph`. Graph structuring and routing policies live strictly inside the review engine; `REVIEW.md` remains plain human/org guidance shared identically across local, CI, and cloud.
3. **Store all verified external callers in the IR:** Never truncate external callers in the graph—a symbol with 200 unchanged callers is *more* important, not less. Sample at prompt-render time and pull additional callers on demand via `review_get_callers`.
4. **Vertical subgraph fan-out (tracks as lenses & tags):** Replace horizontal 6-track × whole-diff fan-out with vertical per-batch fan-out where each subagent evaluates all applicable tracks as lenses and tags findings by `track` (`O(1 × diff)` vs. `O(6 × diff)`).
5. **Separate batch size budget from concurrency cap:** `targetChars` (`12_000` default) protects sub-agent attention quality; concurrency is bounded separately via parallel waves (default `MAX_CONCURRENT_BATCHES = 16`, overridable per run or by `review.parallelism`) instead of force-merging batches past `targetChars`.
6. **Effect Schemas, exhaustive switches & minimal types:** Express IR contracts and closed literal sets as Effect Schemas composing `FileDiff.Info.fields`; narrow all discriminated unions via exhaustive `switch` statements that throw on `default`.
7. **Symbol-less by-file orphan coalescing:** Coalesce unconnected symbol-less hunks (Markdown, JSON, comments, top-of-file imports) per file via `same-file` edges without merging distinct functions or distinct connected components in the same file.
8. **Lazy-loaded review tools:** Gate `review_get_batch` / `review_get_callers` / `review_submit_batch` / `review_get_results` on `reviewStore.hasRuns()` + `ctx.tool.reload()` so normal coding turns pay zero tool-schema token overhead.
9. **Opt-in `/autoreview` toggle in `ctx.storage`:** Explicit `/autoreview --enable` / `--disable` persisted in `ctx.storage`, triggered on durable `session.execution.succeeded` via `ctx.session.synthetic` + info toast, bounded to 2 cycles per user turn on `CRITICAL`/`WARNING` findings only.
10. **Topological foundation-vs-sink peeling (zero test-file regexes):** Oversized connected components peel pure-sink leaf hunks (`outDegree === 0 && externalCallers === 0`) and pure-echo hunks away from foundation hunks purely from the DAG—no hardcoded language-specific test path patterns.
11. **In-memory batch diff pull (`review_get_batch`):** Sub-agents pull their parsed batch hunks (and representative-only echo hunks) directly from `reviewStore` via `review_get_batch` instead of shelling out to `git diff`, reserving `read` strictly for surrounding file context.

### Open (To Settle Next)

1. **Model-aware `targetChars` scaling & oversized-component cutpoints:** How to resolve the sub-agent model's context limit at command time and when to invoke a narrow LLM `split` on mega-components.
2. **Minimum diff threshold for `/autoreview`:** Whether `/autoreview` should skip trivial 1–2 line edits or always run whenever `totalHunks > 0` and `contentHash` changed.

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

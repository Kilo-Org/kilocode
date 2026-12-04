# Semantic Change Graph Review & `/autoreview`

Code review is a three-way trade-off between **time, tokens, and iterations**, complicated by infinite customization (what to check, with what rules, in what modality) and multiple surfaces (local CLI/VS Code, Cloud, and CI). Rather than asking a frontier model to infer git state from scratch and brute-force raw alphabetical diffs, this work introduces a deterministic, zero-token **Semantic Change Graph** intermediate representation (IR) inside the Kilo harness—paired with an opt-in **`/autoreview`** loop that catches and fixes high-confidence defects inside the coding turn.

This architecture delivers concrete local improvements today while laying a single unified foundation for customization and cross-surface scale. Locally, the harness resolves git state deterministically (uncommitted work, feature branches, Agent Manager worktrees, or open PRs), builds a language-aware dependency and blast-radius graph across 36 Tree-sitter grammars, and fans out read-only review subagents vertically per semantic subgraph—cutting redundant diff reads from `O(6 × diff)` to `O(1 × diff)` with schema-grounded findings.

Separating _what changed and how it connects_ (the portable, content-addressed `ChangeGraph` IR) from _how it is judged_ (`--attn`, `REVIEW.md`, org policies, and review modalities) lets the same engine power local `/review`, `/autoreview` - and longer-term, interactive TUI/VS Code human-in-the-loop workflows, CI, and Cloud - while leveraging a moat post-hoc PR bots cannot replicate: owning the coding harness gives us passive session provenance and closed-loop self-correction.

## Why this matters

1. **Tightening the `generate → validate` loop automatically (`/autoreview`):**
   Most value in agentic review comes from closing the feedback loop _inside_ the coding turn rather than waiting for a human or CI bot after a PR is pushed. Opt-in `/autoreview` watches clean root-session completions (`session.execution.succeeded`), scopes the diff strictly to files touched in the current turn, runs parallel subgraph reviewers, and feeds back only high-confidence `CRITICAL`/`WARNING` findings (capped at 2 cycles per user turn) so the agent fixes real bugs before handing control back.

2. **Focusing agent attention with boring CS first, LLMs last:**
   Instead of throwing a frontier model at a raw alphabetical diff (`O(6 × diff)` redundant reads across review tracks), deterministic analysis builds a verifiable `ChangeGraph` IR at zero token cost:
   - **Hunk indexing + 100% coverage invariant** (`graph.ts`) — every hunk belongs to exactly one primary node; unindexed files are tracked explicitly.
   - **Tree-sitter AST symbol extraction & `ClusterChanges` causal edges** (`same-function`, `def → use`, in-diff `use ↔ use`, `rename`, by-file symbol-less coalescing).
   - **Symbol-preserving echo compression** — collapses mechanical ripples (`>= 3` identical AST shapes) into representative hunks so subagents don't burn tokens on repetition.
   - **AST-verified unchanged external callers** (`graph-callers.ts`) — managed `Ripgrep.Service` + Tree-sitter verification surfaces the unchanged blast radius as first-class graph nodes.
   - **Structured tool affordances for last-mile LLM judgment** (`graph-tools.ts`) — subagents fan out vertically per semantic batch (`O(1 × diff)`), pull parsed hunks/callers from memory (`review_get_batch`, `review_get_callers`), and submit schema-validated findings/tags/risk anchored to real `hunkId` / `externalCallerId` targets (`review_submit_batch`, `review_get_results`), without narrative summaries leaking bias into bug-finding.

3. **Diffs as a collection of related change graphs (not an alphabetical file list):**
   Because the IR decomposes a diff into causally connected components and cross-file dependency edges, it unlocks presenting changes as a set of **related subgraphs**—each tracing a single logical change through the files, symbols, and unchanged callers it touches—across the TUI `/review-graph` panel, VS Code notice/walkthrough views, and future `@pierre/diffs` UIs from the exact same serializable artifact.

4. **The unfair moat: we own the harness:**
   Competing tools (CodeRabbit, GitHub Change Groups, standalone PR bots) only ever see the final diff _after_ the code is written. Because Kilo owns the coding harness:
   - **Zero-storage passive session provenance (`graph-provenance.ts`):** Lazily joins `ctx.session` tool calls (`edit` / `write` / `patch`) to final diff hunks via line-shift-resilient line hashes—attributing hunks to specific user prompts (`[P1]`, `[P2]`) vs. `[manual]` edits, bridging cross-cutting changes static analysis can't see, and isolating current-turn edits for `/autoreview`.
   - **Closed-loop execution:** Flagged findings trigger scoped fixes directly in the same session, with configurable review/auto-review models and parallelism.
   - **One portable IR:** Content-addressed (`contentHash`) and `REVIEW.md`-agnostic, so the same engine powers local `/review`, `/autoreview`, CI, and Cloud without recomputing or diverging.

---

## How the `ChangeGraph` IR Works

The `ChangeGraph` is a deterministic, serializable, Effect-Schema-validated data structure built via **strict progressive enhancement**: it works on any raw git diff (local, PR, or CI) with zero LLM tokens and zero session history, and gets sharper when local harness provenance is available.

### Layer 1 — Deterministic Change Graph (`graph.ts`, `graph-callers.ts`)

1. **Hunk Indexing & 100% Coverage:** Parses `FileDiff.Info.patch` via `diff` (`parsePatch`) into stably addressed `IndexedHunk` nodes (`H1..Hn`) with `removed`/`added` lines, deletion-only ranges, and `rename from` metadata. Files with no parsed hunks (binaries, mode-only edits) are preserved explicitly under `unindexedFiles` so nothing is silently dropped.
2. **AST Symbol Extraction:** Reuses `packages/kilo-indexing/src/tree-sitter/languageParser.ts` (`SupportedGrammarExtension`, 36 extensions) to map each hunk to top-level/class-member definitions (filtering nested local helpers), detect exported symbols (`export_statement`), parse `hunk.removed` for deleted definitions/files, and extract AST identifier references. Non-grammar files degrade cleanly.
3. **Symbol-Preserving Echo Compression:** Normalizes AST leaves (strings → `"S"`, numbers → `N`, local identifiers → `I`, while preserving keywords/operators and changed symbol names verbatim) and hashes `(sorted(removed), sorted(added))` into a `shapeClassId`. Classes with `>= 3` identical hunks are marked `isEcho` (precision over recall: a missed fold falls back to normal review, whereas a false collapse hides a bug).
4. **Causal Edges & Connected Components (`ClusterChanges`):** Connects hunks via immutable deterministic edges (`same-function`, `def-use`, in-diff `use-use`, `rename`, and per-file symbol-less `same-file` orphan coalescing). Never links `use ↔ use` on external/stdlib symbols (prevents hairballing). A Disjoint-Set Union (DSU) partitions all hunks into disjoint `GraphComponent[]` subgraphs—every hunk belongs to **exactly one** primary component.
5. **AST-Verified Unchanged External Callers (`graph-callers.ts`):** Scans the repo for exported/changed symbols via `@opencode/core`'s managed `Ripgrep.Service` (chunked 20 symbols/scan, concurrency 4, 5s timeout), then verifies every candidate with Tree-sitter (AST identifier + import linkage check) to filter out comments, strings, and unrelated packages. All verified `ExternalCaller` nodes are stored in the IR (prompt-time sampling never drops graph facts).

### Layer 2 — Lazy Session Provenance (`graph-provenance.ts`)

When running inside a Kilo session, `/review` lazily inspects `ctx.session.context({ sessionID })`, decodes completed `edit` / `write` / `patch` tool calls, and joins them to final diff hunks via `(relativeFile, hash(trimmedAddedLine))` (with `snapshot.files` fallback) so attribution survives line shifts across multiple edits. Hunks are tagged `[P1]`, `[P2]`, … or `[manual]`, and `/autoreview` uses the same mechanism (`extractCurrentTurnTouchedFiles`) to scope review strictly to files touched since the latest human prompt.

### Layer 3 — Vertical Batch Packing & Anti-Narrative-Bias Dispatch (`graph-format.ts`, `graph-runner.ts`, `graph-tools.ts`)

- **Locality-aware bin-packing:** `packReviewBatches` automatically sizes batches to the reviewing model's context window via `resolveReviewContextTokens` (`computeBatchTargetChars`, default `12_000`, clamped `4_000..12_000`), caps non-echo batches at `MAX_FILES_PER_BATCH = 3` files, packs small same-directory/same-file components up to `targetChars`, and isolates pure-echo components into `[PURE-ECHO]` batches.
- **Topological foundation-vs-sink peeling:** Oversized single components are split deterministically from the DAG without hardcoded test-path regexes—peeling pure-sink leaf hunks (`outDegree === 0 && externalCallers === 0`) and pure-echo hunks away from foundation hunks (`def-use`/`rename`/`external-caller` sources).
- **Concurrency separated from batch size:** Parallel subagents run in bounded waves (`MAX_CONCURRENT_BATCHES = 16`, configurable) instead of force-merging batches past `targetChars`.
- **Anti-narrative-bias isolation:** Subagents receive only structural facts (hunks, causal edges, verified external callers, factual prompt tags)—never LLM-written intent summaries that could bias bug-finding.

---

## Visual Overview

### 1. Harness Pipeline & Closed `generate → validate` Loop

```mermaid
flowchart LR
    subgraph Harness["Kilo Coding Harness (Zero-Token Deterministic Analysis)"]
        direction TB
        Diff["Raw Git Diff<br/>(Alphabetical Hunks)"]
        L1["Layer 1: ChangeGraph IR<br/>• Hunk Index (100% coverage)<br/>• Tree-sitter AST defs & refs<br/>• Echo Compression (>=3 ripples)<br/>• Ripgrep + AST External Callers"]
        L2["Layer 2: Session Provenance<br/>• Lazy join of edit/write/patch calls<br/>• Line-hash matching -> [P1], [P2], [manual]<br/>• Current-turn file isolation"]
        Pack["Vertical Batch Packer<br/>Connected Components -> B1..Bn"]
        Diff --> L1
        L1 --> Pack
        L2 --> Pack
    end

    subgraph Agents["Layer 3: Parallel Subagent Review (O(1 x diff))"]
        direction TB
        B1["Subagent B1<br/>(Subgraph C1)"]
        B2["Subagent B2<br/>(Subgraph C2)"]
        Bn["Subagent Bn<br/>(Subgraph Cn)"]
        Tools["In-Memory Pull / Submit Tools<br/>review_get_batch · review_get_callers<br/>review_submit_batch (schema + ID check)"]
        B1 <--> Tools
        B2 <--> Tools
        Bn <--> Tools
    end

    Merge["review_get_results<br/>Deduped, Anchored Findings + Risk/Tags"]
    UI["/review & /review-graph UI<br/>(TUI · VS Code · Cloud)"]
    Auto["/autoreview Self-Fix Loop<br/>CRITICAL/WARNING >= 80%<br/>(max 2 cycles/turn)"]

    Pack --> B1 & B2 & Bn
    Tools --> Merge
    Merge --> UI
    Merge -->|"opt-in on turn end"| Auto
    Auto -.->|"scoped fix prompt"| Diff
```

### 2. Inside a `ChangeGraph` — Nodes, `def → use` Edges, Echoes & Blast Radius

Instead of presenting files A–Z, a single diff is decomposed into independent **causal subgraphs** (`C1`, `C2`, …) where every changed hunk and every unchanged external caller is a first-class addressable node:

```mermaid
flowchart TB
    subgraph C1["Subgraph C1 — Payment Signature Change (Prompt [P1])"]
        direction LR
        H1["H1 · billing.ts:42<br/>def: chargeCard()<br/>exported · [P1]"]
        H2["H2 · billing.ts:78<br/>enclosing: chargeCard()<br/>[P1]"]
        H3["H3 · checkout.ts:19<br/>ref: chargeCard()<br/>[P1]"]
        H4["H4 · refund.ts:11<br/>ref: chargeCard()<br/>[P1]"]
        E1["Echo Group E1<br/>5x identical call-site ripples<br/>(1 representative hunk)"]
        EC1["EC1 · webhooks.ts:88<br/>UNCHANGED external caller<br/>AST-verified ref: chargeCard()"]

        H1 -- "same-function" --> H2
        H1 -- "def → use" --> H3
        H1 -- "def → use" --> H4
        H3 -. "use ↔ use" .- H4
        H1 -- "def → use (echo)" --> E1
        H1 == "external-caller<br/>(blast radius)" ==> EC1
    end

    subgraph C2["Subgraph C2 — Unrelated Feature / Config (Prompt [P2] + Manual)"]
        direction LR
        H5["H5 · retry.ts:15<br/>def: backoffMs()<br/>[P2]"]
        H6["H6 · retry.ts:90<br/>ref: backoffMs()<br/>[manual]"]
        H7["H7 · config.ts:12<br/>symbol-less edit<br/>[P2]"]

        H5 -- "def → use" --> H6
        H5 -. "provenance [P2]" .- H7
    end

    style EC1 stroke-dasharray: 5 5,stroke-width:2px
    style E1 stroke-dasharray: 3 3
```

### 3. Edge Taxonomy & Grounded Findings

Every finding submitted by a subagent must anchor to an existing `hunkId` (`H1..Hn`) or `externalCallerId` (`EC1..ECk`) validated against the live `ChangeGraph` in memory:

```mermaid
flowchart LR
    subgraph Edges["Deterministic Causal Edges"]
        E_SF["same-function<br/>2+ hunks in same AST def"]
        E_DU["def → use<br/>Def symbol X → ref X"]
        E_UU["use ↔ use<br/>2+ in-diff refs to X"]
        E_RN["rename<br/>Old path → new path"]
        E_OR["same-file<br/>Symbol-less orphan hunks"]
        E_EC["external-caller<br/>Exported def → repo caller"]
        E_PR["provenance<br/>Co-edited in prompt [Pk]"]
    end

    DSU(("ClusterChanges DSU<br/>→ Semantic Batches"))

    subgraph Anchors["Schema-Validated Finding Targets"]
        T1["targetId: H3<br/>file + line in hunk range<br/>track · severity · confidence"]
        T2["targetId: EC1<br/>unchanged caller file + exact line<br/>catches broken call sites outside diff"]
    end

    E_SF & E_DU & E_UU & E_RN & E_OR & E_EC & E_PR --> DSU
    DSU --> T1 & T2
```

---

## Slash Commands

### Server Plugin Commands (`packages/kilo-plugin/src/review/`)

#### `/review [options]` _(updated to strict `--flag` syntax + graph fan-out)_

All options use double-dash (`--flag`) syntax; bare words, conflicting targets, and combining `--cancel` with other options are rejected.

- **Target (pick at most one; inferred if omitted):**
  - `--uncommitted` — working tree changes (staged and unstaged)
  - `--staged` — staged changes only
  - `--unpushed` — local commits not yet pushed upstream
  - `--worktree` — current Agent Manager worktree against its parent branch
  - `--branch` — all changes on this branch since its base
  - `--base <ref>` — compare branch against `<ref>` (implies `--branch`)
  - `--commit <hash>` — single commit (7–40 hex characters)
  - `--pr <number | #number | url>` — GitHub pull request by number or URL
- **Delegation (automatic, no effort flag):** batches are packed to the reviewing model's context window, so the only limit on review depth is how much input the model holds per pass. Every batch is delegated and the whole set runs concurrently up to the resolved parallelism.
- **Model & Concurrency:**
  - `--model <provider/model[#variant]>` — override sub-agent model (and optional `#variant`; mutually exclusive with `--inherit-model`)
  - `--variant <name>` — override sub-agent reasoning variant (cannot be combined with `#variant` inside `--model`)
  - `--inherit-model` — use the top-level session's model and variant for all sub-agents
  - `--parallelism <1-64>` — max parallel review sub-agents for this run
- **Guidance & Control:**
  - `--attn "<prompt>"` — focus instructions for the reviewer (repeatable)
  - `--cancel` — cancel an in-progress review for this session (standalone)
  - `--help` — show usage help

#### `/autoreview [option]` _(new)_

Toggles and configures opt-in automatic ChangeGraph code review + self-fix after coding turns (persisted in `ctx.storage`). Accepts `--flag` or bare subcommand form:

- `/autoreview --enable` (`enable`) — enable automatic review + self-fix after clean root-session turns (max 2 cycles/turn, `CRITICAL`/`WARNING` ≥ 80% confidence)
- `/autoreview --disable` (`disable`) — disable automatic code review
- `/autoreview` or `/autoreview --status` (`status`) — show enabled state and active review/auto-review model & parallelism settings
- `/autoreview --cancel` (`cancel`) — cancel an in-progress review for this session
- `/autoreview --model <provider/model[#variant] | default>` (`model ...`, also accepts `=`) — set the auto-review model or reset to the harness fast/small model
- `/autoreview --parallelism <1-64 | default>` (`parallelism ...`, also accepts `=`) — set max parallel review sub-agents or reset to config/default (`16`)
- `/autoreview --help` (`-h`, `help`) — show usage help

### TUI Slash Commands (`packages/tui/src/kilocode/review-graph.tsx`)

- `/review-graph` — toggle the interactive keyboard-navigable Semantic Change Graph panel for the active session
- `/review-model` _(alias: `/review-settings`)_ — open the live review & auto-review model/settings picker (persists via `kilocode.review` RPC)
- `/review-parallelism` — open the live review sub-agent parallelism picker (`1–64` / default)

---

## Agent Tools (`packages/kilo-plugin/src/review/graph-tools.ts`)

Lazy-loaded via `ctx.tool.transform` + `ctx.tool.reload()` only while `reviewStore.hasRuns()` is true (zero tool-schema token overhead on normal coding turns).

| Tool                      | Purpose                                                                                                                                                                                                                                                                                                 | Parameters                                                                                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`review_get_batch`**    | Pulls a batch's parsed hunks (`inline`, `echo` representative pointer, or `read-from-disk`), causal edges, and provenance directly from in-memory `reviewStore` — eliminating redundant `git diff` shell calls.                                                                                         | `reviewId: string`<br>`batchId: string`<br>`includeLarge?: boolean` _(bounded removed/added lines for large or deleted hunks)_                                                                                                                                                 |
| **`review_get_callers`**  | Paginated, filterable pull tool for AST-verified unchanged external callers truncated from the prompt.                                                                                                                                                                                                  | `reviewId: string`<br>`symbol?: string`<br>`batchId?: string`<br>`offset?: int` _(default `0`)_<br>`limit?: int` _(default `50`, max `200`)_                                                                                                                                   |
| **`review_submit_batch`** | Submits structured per-batch tags, risk (`low \| medium \| high`), and findings; validates `batchId`, `targetId` (`hunkId` or `externalCallerId`), `file`, line range / exact caller line, and `confidence (1–100)` against the live `ChangeGraph`, rejecting hallucinated anchors with valid-ID lists. | `reviewId: string`<br>`batchId: string`<br>`tracksEvaluated: ReviewTrack[]`<br>`tags: ReviewTrack[]`<br>`risk: "low" \| "medium" \| "high"`<br>`findings: ReviewFinding[]` _(`targetId`, `file`, `line`, `track`, `severity`, `confidence`, `title`, `problem`, `suggestion`)_ |
| **`review_get_results`**  | Returns merged, deduplicated, severity-sorted (`CRITICAL` → `WARNING` → `SUGGESTION`) findings, per-batch summaries, and coverage (`submittedBatches` / `missingBatches`).                                                                                                                              | `reviewId: string`                                                                                                                                                                                                                                                             |

---

## What's Included

- **Layer 1 — Deterministic `ChangeGraph` IR & External Callers:** `packages/kilo-plugin/src/review/graph.ts`, `graph-callers.ts`, `packages/kilo-indexing/src/tree-sitter/languageParser.ts`
- **Layer 2 — Lazy `SessionProvenance`:** `packages/kilo-plugin/src/review/graph-provenance.ts`
- **Layer 3 — Vertical Batch Packing, Harness Fan-Out & Structured Tools:** `packages/kilo-plugin/src/review/graph-format.ts`, `graph-runner.ts`, `graph-tools.ts`, `graph-summary.ts`, `graph-mermaid.ts`
- **Opt-in `/autoreview` & Review Settings:** `packages/kilo-plugin/src/review/autoreview.ts`, `settings.ts`, `controller.ts`, plus TUI (`/review-graph`, `/review-model`, `/review-parallelism`) and VS Code status/settings surfaces

---

## Glossary & Prior Art References

| Term                                                               | Definition                                                                                                                                                                                                                                                                                                                                                | Sourced From / Implemented In                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Comprehension Debt**                                             | The bottleneck created when coding agents generate multi-file diffs faster than humans (or reviewers) can build a mental model of what changed and why.                                                                                                                                                                                                   | [`wyeworks/accountable-review`](https://github.com/wyeworks/accountable-review)                                                                                                                                                                                         |
| **`ChangeGraph` IR**                                               | Deterministic, schema-validated, content-addressed intermediate representation decomposing a git diff into indexed hunks, causal edges, echo classes, connected components, and unchanged external callers before any LLM runs.                                                                                                                           | Inspired by [CodeRabbit Change Stack](https://docs.coderabbit.ai/change-stack), [`jamesaphoenix/diff-core`](https://github.com/jamesaphoenix/diff-core), and UCSD [_CG-Diff_](https://arxiv.org/html/2609.32057v1) · `packages/kilo-plugin/src/review/graph.ts`         |
| **100% Hunk Coverage Invariant**                                   | Strict partition guarantee that every parsed diff hunk belongs to **exactly one** primary component/node (never silently dropped, never duplicated across primary nodes); files without parsed hunks are tracked in `unindexedFiles`.                                                                                                                     | [`diffwalk.dev`](https://diffwalk.dev/) & UCSD [_CG-Diff_](https://arxiv.org/html/2609.32057v1) (avoiding node duplication and silent drops) · `packages/kilo-plugin/src/review/graph.ts`                                                                               |
| **`ClusterChanges` Edges (`same-function`, `def-use`, `use-use`)** | Three-rule deterministic edge model: hunks inside the same enclosing function stay atomic (`same-function`), definitions link to references (`def-use`), and call sites link to each other (`use-use`) **only** for symbols defined inside the diff (never stdlib/external calls, preventing hairball collapse).                                          | Microsoft Research [_ClusterChanges_ (Barnett et al., 2015)](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/barnett2015hdh.pdf) · `packages/kilo-plugin/src/review/graph.ts`                                                                       |
| **Symbol-Preserving Echo Filter (`shapeClassId`, `isEcho`)**       | AST-leaf normalization (strings → `"S"`, numbers → `N`, local identifiers → `I`, preserving keywords/operators and changed symbol names verbatim) that hashes `(sorted(removed), sorted(added))` and collapses classes with `>= 3` identical hunks into one representative hunk. Follows precision-over-recall so bugs are never hidden by false folding. | [`thepartly/differential`](https://github.com/thepartly/differential) (echo filter / shape hashing) & [`plannotator/sem-jiff`](https://github.com/plannotator/sem-jiff) (precision-over-recall rule) · `packages/kilo-plugin/src/review/graph.ts`                       |
| **Unchanged Blast Radius (`ExternalCaller`)**                      | Unchanged call sites elsewhere in the repo that reference a modified or deleted exported symbol, surfaced as first-class addressable graph nodes (`EC1..ECk`) via managed `Ripgrep.Service` + Tree-sitter AST & import verification. Stored completely in the IR; sampled only at prompt time.                                                            | [`wyeworks/accountable-review`](https://github.com/wyeworks/accountable-review) ("unchanged code whose meaning changed") & [`pridont/jury`](https://github.com/pridont/jury) ("uses outside this change") · `packages/kilo-plugin/src/review/graph-callers.ts`          |
| **Orphan Coalescing (`same-file`)**                                | Grouping unconnected symbol-less hunks (Markdown, JSON, comments, top-of-file imports) per file—folding them into a file's single component only when unambiguous—so non-symbol scaffolding is never dropped or merged across unrelated functions.                                                                                                        | UCSD [_CG-Diff_](https://arxiv.org/html/2609.32057v1) (call-graph blind spots on configs/imports) · `packages/kilo-plugin/src/review/graph.ts`                                                                                                                          |
| **Session Provenance (`[P1]`, `[P2]`, `[manual]`)**                | Zero-storage lazy attribution joining `ctx.session` `edit`/`write`/`patch` tool calls to final diff hunks via `(file, hash(trimmedAddedLine))` so matches survive line shifts, bridging cross-cutting edits static analysis can't see and isolating current-turn edits for `/autoreview`.                                                                 | Kilo harness-native (`ctx.session`) · `packages/kilo-plugin/src/review/graph-provenance.ts`                                                                                                                                                                             |
| **Narrative Bias Trap**                                            | Observed failure mode where feeding LLM-generated intent/grouping summaries into bug-finding reviewers makes buggy removals look like "coherent migrations," lowering defect recall. Avoided by passing only deterministic structural facts to subagents.                                                                                                 | [Sentry Warden `#313`](https://github.com/getsentry/warden/issues/313) · `packages/kilo-plugin/src/review/graph-format.ts`, `graph-runner.ts`                                                                                                                           |
| **Vertical Batch Fan-Out (`ReviewBatch`)**                         | Packing connected components into size-budgeted batches (`targetChars`, default `12_000`) and running 1 subagent per batch across all review tracks as lenses/tags—cutting redundant diff reads from `O(6 × diff)` to `O(1 × diff)` while bounding concurrency separately via waves (`MAX_CONCURRENT_BATCHES = 16`).                                      | Inspired by [Alibaba `open-code-review#1171`](https://github.com/alibaba/open-code-review/issues/1171) (token-budgeting groups) & [_Beyond Summaries_ (2026)](https://arxiv.org/html/2605.26100) · `packages/kilo-plugin/src/review/graph-format.ts`, `graph-runner.ts` |
| **Foundation-vs-Sink Peeling**                                     | Language-agnostic DAG splitting for oversized connected components: peels pure-sink leaf hunks (`outDegree === 0 && externalCallers === 0`) and pure-echo hunks away from foundation hunks (`def-use`/`rename`/`external-caller` sources) without hardcoded test-file regexes.                                                                            | Kilo review engine · `packages/kilo-plugin/src/review/graph-format.ts`                                                                                                                                                                                                  |
| **Grounded Finding Anchor (`targetId`)**                           | Schema-validated link requiring every subagent finding submitted via `review_submit_batch` to reference a real `hunkId` (`H1..Hn`) or `externalCallerId` (`EC1..ECk`) and valid line range in the live `ChangeGraph`, rejecting hallucinated anchors.                                                                                                     | Inspired by [`jamesaphoenix/diff-core`](https://github.com/jamesaphoenix/diff-core) (narrow structured ops over grounded IDs) · `packages/kilo-plugin/src/review/graph-tools.ts`                                                                                        |
| **`contentHash`**                                                  | Deterministic hash over the diff inputs (`file:status:patch`) used to skip redundant `/autoreview` runs on unchanged diffs and enable future cross-surface IR caching.                                                                                                                                                                                    | Kilo review engine · `packages/kilo-plugin/src/review/graph.ts`, `autoreview.ts`                                                                                                                                                                                        |

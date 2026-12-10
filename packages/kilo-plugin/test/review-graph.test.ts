import type { SessionMessage } from "@opencode/schema/session-message"
import { SessionID } from "@opencode/schema/session-id"
import { Environment } from "@opencode/core/environment/index"
import { Ripgrep } from "@opencode/core/ripgrep"
import { Entry } from "@opencode/schema/filesystem"
import { RelativePath } from "@opencode/schema/schema"
import type { FileDiff } from "@opencode/schema/file-diff"
import { loadRequiredLanguageParsers } from "@kilocode/kilo-indexing/tree-sitter"
import { describe, expect, test } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  buildChangeGraph,
  buildDeterministicGraph,
  MAX_DEF_USE_EDGES_PER_SYMBOL,
  normalizeLineForShape,
  type ChangeGraph,
} from "../src/review/graph"
import { loadCachedLanguageParsers } from "../src/review/graph-callers"
import {
  computeBatchTargetChars,
  formatExpandableGraphSummary,
  formatGraphForReview,
  MAX_CONCURRENT_BATCHES,
  MAX_EDGES_PER_BATCH,
  MAX_FILES_PER_BATCH,
  packReviewBatches,
  ReviewBatch,
} from "../src/review/graph-format"
import { BatchHunkPayload, createReviewStore, makeReviewTools, summarizeReviewRun } from "../src/review/graph-tools"
import {
  formatBatchSubAgentPrompt,
  formatCleanApprovalReport,
  formatManualReviewSynthesisPrompt,
  MIN_SYNTHESIS_SUGGESTION_CONFIDENCE,
} from "../src/review/graph-runner"
import { buildBatchSummaries } from "../src/review/graph-summary"
import { createCallerDiscoveryAccess } from "../src/review/permissions"
import { generatePrompt } from "../src/review/prompt"
import type { Scope } from "../src/review/scope"

const callerAccess = (directory: string) => createCallerDiscoveryAccess([
  { action: "grep", resource: "*", effect: "allow" },
  { action: "read", resource: "*", effect: "allow" },
], directory)

const makePatch = (file: string, body: string, opts?: { oldFile?: string; status?: FileDiff.Info["status"] }): FileDiff.Info => {
  const header = opts?.oldFile
    ? `diff --git a/${opts.oldFile} b/${file}\nrename from ${opts.oldFile}\nrename to ${file}\n--- a/${opts.oldFile}\n+++ b/${file}\n`
    : `--- a/${file}\n+++ b/${file}\n`
  const lines = body.split("\n")
  const additions = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length
  const deletions = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length
  return {
    file,
    patch: `${header}${body}\n`,
    additions,
    deletions,
    status: opts?.status ?? "modified",
  }
}

const pad = (label: string, len = 260, fill = "x") => `const ${label} = "${fill.repeat(len)}"`

describe("review ChangeGraph (Layer 1 deterministic core)", () => {
  test("symbol-preserving echo filter collapses repetitive ripples without colliding distinct symbols", () => {
    const changed = new Set(["fetchUser", "fetchPost"])
    expect(normalizeLineForShape("  const user = fetchUser(request.userId, ctx)", changed)).toBe(
      "I I = fetchUser(I.I, ctx)",
    )
    expect(normalizeLineForShape("  const post = fetchPost(request.postId, ctx)", changed)).toBe(
      "I I = fetchPost(I.I, ctx)",
    )

    const patches: FileDiff.Info[] = [
      makePatch("src/api.ts", "@@ -1,3 +1,3 @@\n-export function fetchUser(id: string) {\n+export function fetchUser(id: string, ctx: Ctx) {\n   return id\n }"),
      makePatch("src/a.ts", "@@ -4,1 +4,1 @@\n-const user = fetchUser(request.userId)\n+const user = fetchUser(request.userId, ctx)"),
      makePatch("src/b.ts", "@@ -8,1 +8,1 @@\n-const owner = fetchUser(repo.ownerId)\n+const owner = fetchUser(repo.ownerId, ctx)"),
      makePatch("src/c.ts", "@@ -12,1 +12,1 @@\n-const author = fetchUser(item.authorId)\n+const author = fetchUser(item.authorId, ctx)"),
      // Outlier in a call site that also adds extra logic: must NOT collapse into the echo class.
      makePatch(
        "src/d.ts",
        "@@ -20,1 +20,2 @@\n-const admin = fetchUser(cfg.adminId)\n+const admin = fetchUser(cfg.adminId, ctx)\n+if (!admin) throw new Error('missing')",
      ),
      // Distinct symbol with identical call-site structure: must NOT collide with fetchUser echo class.
      makePatch("src/p1.ts", "@@ -2,1 +2,1 @@\n-const post = fetchPost(req.postId)\n+const post = fetchPost(req.postId, ctx)"),
    ]

    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/api.ts": {
          definitions: [{ name: "fetchUser", startLine: 1, endLine: 3, nameLine: 1 }],
          references: [],
        },
      },
    })

    const echoClasses = Object.values(graph.shapeClasses).filter((cls) => cls.isEcho)
    expect(echoClasses).toHaveLength(1)
    expect(echoClasses[0]!.hunkIds).toHaveLength(3)
    expect(graph.stats.collapsedEchoHunks).toBe(2)

    // Outlier hunk (src/d.ts) and distinct-symbol hunk (src/p1.ts) stay outside the echo class.
    const dHunk = Object.values(graph.hunks).find((h) => h.file === "src/d.ts")!
    const p1Hunk = Object.values(graph.hunks).find((h) => h.file === "src/p1.ts")!
    expect(graph.shapeClasses[dHunk.shapeClassId]!.isEcho).toBe(false)
    expect(p1Hunk.shapeClassId).not.toBe(echoClasses[0]!.id)

    // 100% hunk coverage strict partition invariant.
    const partitioned = graph.components.flatMap((c) => c.hunkIds).sort()
    expect(partitioned).toEqual(Object.keys(graph.hunks).sort())
    expect(new Set(partitioned).size).toBe(graph.stats.totalHunks)
  })

  test("ClusterChanges 3-rule edges: same-function stays atomic, def->use links callers, external stdlib calls never hairball", () => {
    const patches: FileDiff.Info[] = [
      // Two separate hunks inside the same function `validateToken`
      makePatch(
        "src/auth.ts",
        [
          "@@ -2,2 +2,2 @@",
          "-export function validateToken(raw: string) {",
          "+export function validateToken(raw: string, strict: boolean) {",
          "   const trimmed = raw.trim()",
          "@@ -10,1 +10,1 @@",
          "-  return trimmed.length > 0",
          "+  return strict ? trimmed.length > 10 : trimmed.length > 0",
        ].join("\n"),
      ),
      // Caller of validateToken in another file
      makePatch("src/middleware.ts", "@@ -5,1 +5,1 @@\n-  if (!validateToken(header)) return 401\n+  if (!validateToken(header, true)) return 401"),
      // Two completely unrelated files that both add `console.log(...)` -> must NOT merge!
      makePatch("src/billing.ts", "@@ -3,1 +3,2 @@\n const total = 42\n+console.log(total)"),
      makePatch("src/metrics.ts", "@@ -7,1 +7,2 @@\n const count = 99\n+console.log(count)"),
    ]

    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/auth.ts": {
          definitions: [{ name: "validateToken", startLine: 1, endLine: 15, nameLine: 2 }],
          references: [],
        },
        "src/middleware.ts": {
          definitions: [{ name: "authMiddleware", startLine: 1, endLine: 10, nameLine: 1 }],
          references: [{ name: "validateToken", line: 5 }],
        },
        "src/billing.ts": {
          definitions: [{ name: "computeTotal", startLine: 1, endLine: 8, nameLine: 1 }],
          references: [{ name: "console", line: 4 }],
        },
        "src/metrics.ts": {
          definitions: [{ name: "recordMetric", startLine: 1, endLine: 10, nameLine: 1 }],
          references: [{ name: "console", line: 8 }],
        },
      },
      externalCallers: [
        {
          id: "E1",
          file: "src/legacy-handler.ts",
          line: 44,
          symbol: "validateToken",
          snippet: "if (!validateToken(req.token)) throw new Error('denied')",
        },
      ],
    })

    // Expect 3 clean components: {auth.ts hunks + middleware.ts}, {billing.ts}, {metrics.ts}.
    expect(graph.components).toHaveLength(3)

    const authComponent = graph.components.find((c) => c.symbols.includes("validateToken"))!
    expect(authComponent.hunkIds).toHaveLength(3)
    expect(authComponent.externalCallerIds).toEqual(["E1"])

    const billingHunk = Object.values(graph.hunks).find((h) => h.file === "src/billing.ts")!
    const metricsHunk = Object.values(graph.hunks).find((h) => h.file === "src/metrics.ts")!
    const billingComp = graph.components.find((c) => c.hunkIds.includes(billingHunk.id))!
    const metricsComp = graph.components.find((c) => c.hunkIds.includes(metricsHunk.id))!
    expect(billingComp.id).not.toBe(metricsComp.id)
  })

  test("Tree-sitter AST shape normalization preserves keywords without a keyword list and collapses short/long locals", async () => {
    const parsers = await loadRequiredLanguageParsers(["sample.ts"])
    const tsParser = parsers.ts!.parser
    const changed = new Set(["fetchUser"])

    // Short (3-char `req`, `ctx`) and longer (`repo`, `context`) local identifiers collapse identically.
    const a = normalizeLineForShape("const user = fetchUser(req.userId, ctx)", changed, tsParser)
    const b = normalizeLineForShape("const owner = fetchUser(repo.ownerId, context)", changed, tsParser)
    expect(a).toBe(b)
    expect(a).toBe("const I = fetchUser ( I . I , I )")

    // Language keywords (`return` vs `throw`) stay distinct automatically via Tree-sitter unnamed tokens.
    const ret = normalizeLineForShape("return fetchUser(req.id)", changed, tsParser)
    const thr = normalizeLineForShape("throw fetchUser(req.id)", changed, tsParser)
    expect(ret).not.toBe(thr)
  })

  test("buildChangeGraph runs end-to-end with real Tree-sitter AST parsing and ripgrep external callers", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-review-graph-"))
    try {
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(
        path.join(dir, "src", "token.ts"),
        [
          "export function verifySessionToken(token: string, strict: boolean) {",
          "  if (strict && token.length < 16) return false",
          "  return token.length > 0",
          "}",
          "",
        ].join("\n"),
      )
      await writeFile(
        path.join(dir, "src", "route.ts"),
        [
          'import { verifySessionToken } from "./token"',
          "export function handleRequest(header: string) {",
          "  return verifySessionToken(header, true)",
          "}",
          "",
        ].join("\n"),
      )
      // Unchanged file calling verifySessionToken (external blast radius!)
      await writeFile(
        path.join(dir, "src", "legacy-worker.ts"),
        [
          'import { verifySessionToken } from "./token"',
          "export function runWorker(tok: string) {",
          "  return verifySessionToken(tok, false)",
          "}",
          "",
        ].join("\n"),
      )
      // Non-grammar file to verify graceful fallback
      await writeFile(path.join(dir, "NOTES.txt"), "updated notes\n")

      const patches: FileDiff.Info[] = [
        makePatch(
          "src/token.ts",
          "@@ -1,3 +1,4 @@\n-export function verifySessionToken(token: string) {\n+export function verifySessionToken(token: string, strict: boolean) {\n+  if (strict && token.length < 16) return false\n   return token.length > 0\n }",
        ),
        makePatch(
          "src/route.ts",
          "@@ -2,3 +2,3 @@\n export function handleRequest(header: string) {\n-  return verifySessionToken(header)\n+  return verifySessionToken(header, true)\n }",
        ),
        makePatch("NOTES.txt", "@@ -1,1 +1,1 @@\n-old notes\n+updated notes"),
      ]

      const graph = await Effect.runPromise(buildChangeGraph({ patches, directory: dir, access: callerAccess(dir) }))

      expect(graph.stats.totalFiles).toBe(3)
      expect(graph.stats.totalHunks).toBe(3)

      const tokenHunk = Object.values(graph.hunks).find((h) => h.file === "src/token.ts")!
      const routeHunk = Object.values(graph.hunks).find((h) => h.file === "src/route.ts")!
      expect(tokenHunk.symbolsDefined).toContain("verifySessionToken")
      expect(routeHunk.symbolsReferenced).toContain("verifySessionToken")

      // token.ts + route.ts connected into one component; NOTES.txt isolated in its own component
      expect(graph.components).toHaveLength(2)
      const tokenComponent = graph.components.find((c) => c.hunkIds.includes(tokenHunk.id))!
      expect(tokenComponent.hunkIds).toContain(routeHunk.id)

      // Unchanged caller in legacy-worker.ts surfaced as first-class ExternalCaller
      const legacyCallers = Object.values(graph.externalCallers).filter((c) => c.file.endsWith("legacy-worker.ts"))
      expect(legacyCallers.length).toBeGreaterThanOrEqual(1)
      expect(tokenComponent.externalCallerIds.length).toBeGreaterThanOrEqual(1)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("rename edges link a renamed module to import-update hunks without merging unrelated files", () => {
    const patches: FileDiff.Info[] = [
      makePatch("src/sessionAuth.ts", "@@ -1,2 +1,2 @@\n-// oldAuth module\n+// sessionAuth module\n export const ok = true", {
        oldFile: "src/oldAuth.ts",
      }),
      makePatch("src/a.ts", '@@ -1,1 +1,1 @@\n-import { ok } from "./oldAuth"\n+import { ok } from "./sessionAuth"'),
      makePatch("src/b.ts", '@@ -1,1 +1,1 @@\n-import { ok } from "./oldAuth"\n+import { ok } from "./sessionAuth"'),
      makePatch("src/unrelated.ts", "@@ -1,1 +1,1 @@\n-export const version = 1\n+export const version = 2"),
    ]

    const graph = buildDeterministicGraph({ patches })

    const renameEdges = graph.edges.filter((edge) => edge.kind === "rename")
    expect(renameEdges).toHaveLength(2)
    expect(renameEdges.every((edge) => edge.symbol === "oldAuth")).toBe(true)

    // {sessionAuth.ts, a.ts, b.ts} in one component, unrelated.ts in a second component
    expect(graph.components).toHaveLength(2)
    const renameComp = graph.components.find((c) => c.hunkIds.length === 3)!
    expect(renameComp).toBeDefined()
  })

  test("deleted functions and deleted files still extract symbols, link def-use edges, and surface unchanged external callers", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-review-graph-deleted-"))
    try {
      await mkdir(path.join(dir, "src"), { recursive: true })
      // src/auth.ts after deleting `deprecatedVerify`
      await writeFile(path.join(dir, "src", "auth.ts"), "export function activeVerify(tok: string) {\n  return tok.length > 0\n}\n")
      // src/cleanup.ts removed its call to `deprecatedVerify`
      await writeFile(path.join(dir, "src", "cleanup.ts"), "export function clean() {\n  return true\n}\n")
      // Unchanged file still calling BOTH the deleted function and the function from the deleted file!
      await writeFile(
        path.join(dir, "src", "forgotten-consumer.ts"),
        [
          'import { deprecatedVerify } from "./auth"',
          'import { formatLegacyHeader } from "./legacyHelper"',
          "export function run(tok: string) {",
          "  return deprecatedVerify(formatLegacyHeader(tok))",
          "}",
          "",
        ].join("\n"),
      )
      // Note: src/legacyHelper.ts is NOT written to disk (it was deleted!)

      const patches: FileDiff.Info[] = [
        makePatch(
          "src/auth.ts",
          "@@ -1,6 +1,3 @@\n-export function deprecatedVerify(tok: string) {\n-  return tok === 'ok'\n-}\n export function activeVerify(tok: string) {\n   return tok.length > 0\n }",
        ),
        makePatch(
          "src/cleanup.ts",
          "@@ -1,3 +1,3 @@\n export function clean() {\n-  return deprecatedVerify('ok')\n+  return true\n }",
        ),
        makePatch(
          "src/legacyHelper.ts",
          "@@ -1,3 +0,0 @@\n-export function formatLegacyHeader(v: string) {\n-  return `Bearer ${v}`\n-}",
          { status: "deleted" },
        ),
      ]

      const graph = await Effect.runPromise(buildChangeGraph({ patches, directory: dir, access: callerAccess(dir) }))

      const authHunk = Object.values(graph.hunks).find((h) => h.file === "src/auth.ts")!
      const cleanupHunk = Object.values(graph.hunks).find((h) => h.file === "src/cleanup.ts")!
      const deletedFileHunk = Object.values(graph.hunks).find((h) => h.file === "src/legacyHelper.ts")!

      expect(authHunk.symbolsDefined).toContain("deprecatedVerify")
      expect(deletedFileHunk.symbolsDefined).toContain("formatLegacyHeader")

      // def-use connects deleted `deprecatedVerify` to `cleanup.ts`
      const defUse = graph.edges.find(
        (e) => e.kind === "def-use" && e.fromId === authHunk.id && e.toId === cleanupHunk.id && e.symbol === "deprecatedVerify",
      )
      expect(defUse).toBeDefined()

      // External callers in forgotten-consumer.ts surfaced for BOTH deleted symbols
      const externalSymbols = Object.values(graph.externalCallers).map((c) => c.symbol)
      expect(externalSymbols).toContain("deprecatedVerify")
      expect(externalSymbols).toContain("formatLegacyHeader")
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("same-file orphan coalescing groups multi-hunk files separately per file and folds standalone imports into a single-component file", () => {
    const patches: FileDiff.Info[] = [
      // Three separate hunks in docs/spec.md -> should coalesce into 1 component
      makePatch(
        "docs/spec.md",
        [
          "@@ -1,1 +1,1 @@",
          "-old intro",
          "+new intro",
          "@@ -20,1 +20,1 @@",
          "-old middle",
          "+new middle",
          "@@ -50,1 +50,1 @@",
          "-old end",
          "+new end",
        ].join("\n"),
      ),
      // Two separate hunks in a DIFFERENT orphan file -> must coalesce together, but stay separate from docs/spec.md
      makePatch(
        "docs/changelog.md",
        ["@@ -1,1 +1,1 @@", "-v1", "+v2", "@@ -10,1 +10,1 @@", "-old note", "+new note"].join("\n"),
      ),
      // Code file with a standalone import hunk + one connected function hunk
      makePatch(
        "src/service.ts",
        [
          "@@ -1,1 +1,2 @@",
          ' import { a } from "./a"',
          '+import { b } from "./b"',
          "@@ -10,2 +11,2 @@",
          "-export function runService() {",
          "+export function runService(flag: boolean) {",
          "   return true",
        ].join("\n"),
      ),
      makePatch("src/caller.ts", "@@ -5,1 +5,1 @@\n-runService()\n+runService(true)"),
    ]

    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/service.ts": {
          definitions: [{ name: "runService", startLine: 10, endLine: 15, nameLine: 11, exported: true }],
          references: [],
        },
        "src/caller.ts": {
          definitions: [{ name: "main", startLine: 1, endLine: 8, nameLine: 1, exported: true }],
          references: [{ name: "runService", line: 5 }],
        },
      },
    })

    // Expect exactly 3 components: {docs/spec.md (3 hunks)}, {docs/changelog.md (2 hunks)}, {src/service.ts + src/caller.ts (3 hunks)}
    expect(graph.components).toHaveLength(3)
    const specComp = graph.components.find((c) => c.hunkIds.every((id) => graph.hunks[id]!.file === "docs/spec.md"))!
    const changelogComp = graph.components.find((c) =>
      c.hunkIds.every((id) => graph.hunks[id]!.file === "docs/changelog.md"),
    )!
    const codeComp = graph.components.find((c) => c.symbols.includes("runService"))!
    expect(specComp.hunkIds).toHaveLength(3)
    expect(changelogComp.hunkIds).toHaveLength(2)
    expect(codeComp.hunkIds).toHaveLength(3)

    // Verify same-file edges were emitted for coalesced orphan hunks
    const sameFileEdges = graph.edges.filter((edge) => edge.kind === "same-file")
    expect(sameFileEdges.length).toBeGreaterThanOrEqual(4)
  })

  test("same-file orphan coalescing never merges two distinct connected components that share a file", () => {
    const patches: FileDiff.Info[] = [
      // One file with TWO independent functions (each connected to a different caller) + TWO unconnected orphan hunks
      makePatch(
        "src/multi.ts",
        [
          "@@ -1,1 +1,1 @@",
          "-// header comment A",
          "+// header comment B",
          "@@ -10,2 +10,2 @@",
          "-export function funcAlpha() {",
          "+export function funcAlpha(x: number) {",
          "   return 1",
          "@@ -30,2 +30,2 @@",
          "-export function funcBeta() {",
          "+export function funcBeta(y: string) {",
          "   return 2",
          "@@ -50,1 +50,1 @@",
          "-// footer comment A",
          "+// footer comment B",
        ].join("\n"),
      ),
      makePatch("src/caller-alpha.ts", "@@ -2,1 +2,1 @@\n-funcAlpha()\n+funcAlpha(1)"),
      makePatch("src/caller-beta.ts", "@@ -2,1 +2,1 @@\n-funcBeta()\n+funcBeta('ok')"),
    ]

    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/multi.ts": {
          definitions: [
            { name: "funcAlpha", startLine: 10, endLine: 15, nameLine: 10, exported: true },
            { name: "funcBeta", startLine: 30, endLine: 35, nameLine: 30, exported: true },
          ],
          references: [],
        },
        "src/caller-alpha.ts": {
          definitions: [{ name: "callAlpha", startLine: 1, endLine: 4, nameLine: 1, exported: true }],
          references: [{ name: "funcAlpha", line: 2 }],
        },
        "src/caller-beta.ts": {
          definitions: [{ name: "callBeta", startLine: 1, endLine: 4, nameLine: 1, exported: true }],
          references: [{ name: "funcBeta", line: 2 }],
        },
      },
    })

    // Expect 3 disjoint components: {funcAlpha + caller-alpha}, {funcBeta + caller-beta}, {2 orphan comment hunks in src/multi.ts}
    expect(graph.components).toHaveLength(3)
    const alphaComp = graph.components.find((c) => c.symbols.includes("funcAlpha"))!
    const betaComp = graph.components.find((c) => c.symbols.includes("funcBeta"))!
    expect(alphaComp.id).not.toBe(betaComp.id)
    expect(alphaComp.hunkIds).toHaveLength(2)
    expect(betaComp.hunkIds).toHaveLength(2)

    const orphanComp = graph.components.find((c) => c.id !== alphaComp.id && c.id !== betaComp.id)!
    expect(orphanComp.hunkIds).toHaveLength(2)
    expect(orphanComp.hunkIds.every((id) => graph.hunks[id]!.file === "src/multi.ts")).toBe(true)
  })

  test("SSCCE: two unrelated function changes in a single file produce two separate components", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-review-graph-sscce-"))
    try {
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(
        path.join(dir, "src", "utils.ts"),
        [
          "export function calculateTax(amount: number, rate: number) {",
          "  return Math.round(amount * rate * 100) / 100",
          "}",
          "",
          "export function formatReceipt(label: string, total: number) {",
          "  return `${label.toUpperCase()}: $${total.toFixed(2)}`",
          "}",
          "",
        ].join("\n"),
      )

      const patches: FileDiff.Info[] = [
        makePatch(
          "src/utils.ts",
          [
            "@@ -1,3 +1,3 @@",
            " export function calculateTax(amount: number, rate: number) {",
            "-  return amount * rate",
            "+  return Math.round(amount * rate * 100) / 100",
            " }",
            "@@ -5,3 +5,3 @@",
            " export function formatReceipt(label: string, total: number) {",
            "-  return `${label}: $${total}`",
            "+  return `${label.toUpperCase()}: $${total.toFixed(2)}`",
            " }",
          ].join("\n"),
        ),
      ]

      const graph = await Effect.runPromise(buildChangeGraph({ patches, directory: dir }))

      expect(graph.stats.totalFiles).toBe(1)
      expect(graph.stats.totalHunks).toBe(2)
      expect(graph.components).toHaveLength(2)
      expect(graph.components.map((c) => c.symbols).sort()).toEqual([["calculateTax"], ["formatReceipt"]])
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("packReviewBatches + generatePrompt injects <change-graph> with vertical batch fan-out and external-caller allowance", () => {
    const patches: FileDiff.Info[] = [
      makePatch("src/auth.ts", "@@ -1,2 +1,2 @@\n-export function checkAuth(tok: string) {\n+export function checkAuth(tok: string, strict: boolean) {\n   return tok.length > 0"),
      makePatch("src/a.ts", "@@ -3,1 +3,1 @@\n-const res = checkAuth(request.tok)\n+const res = checkAuth(request.tok, true)"),
      makePatch("src/b.ts", "@@ -4,1 +4,1 @@\n-const val = checkAuth(session.tok)\n+const val = checkAuth(session.tok, true)"),
      makePatch("src/c.ts", "@@ -5,1 +5,1 @@\n-const out = checkAuth(payload.tok)\n+const out = checkAuth(payload.tok, true)"),
    ]

    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/auth.ts": {
          definitions: [{ name: "checkAuth", startLine: 1, endLine: 3, nameLine: 1, exported: true }],
          references: [],
        },
      },
      externalCallers: [
        {
          id: "E1",
          file: "src/legacy.ts",
          line: 12,
          symbol: "checkAuth",
          snippet: "if (!checkAuth(raw)) return 401",
        },
      ],
    })

    const batches = packReviewBatches(graph)
    expect(batches.length).toBeGreaterThanOrEqual(1)
    const rendered = formatGraphForReview(graph, batches)
    expect(rendered).toContain('external-caller E1: "src/legacy.ts":12 [checkAuth]')

    const scope: Scope = {
      target: "uncommitted",
      files: patches.map((p) => ({ file: p.file, additions: p.additions, deletions: p.deletions, status: p.status })),
      size: { lines: 120, files: 4, tier: "medium" },
      patches,
    }
    const args = { target: { kind: "uncommitted" as const }, guidance: "" }

    const withGraph = generatePrompt(args, scope, graph, "rev_fixture")
    expect(withGraph).toContain("## Semantic Change Graph")
    expect(withGraph).toContain("<change-graph>")
    expect(withGraph).toContain("unchanged external callers listed in the Semantic Change Graph")
    expect(withGraph).toContain("2. Spawn one sub-agent per review batch in the Semantic Change Graph")
    expect(withGraph).not.toContain("sub-agent per track")
    expect(withGraph).toContain("tag each finding with its `track`")

    const withoutGraph = generatePrompt(args, scope)
    expect(withoutGraph).not.toContain("## Semantic Change Graph")
    expect(withoutGraph).toContain("Spawn one sub-agent per track")
  })

  test("packReviewBatches respects targetChars without forced merges, isolates pure-echo batches, and prompts waves past concurrency cap", () => {
    // 17 files too large to share a 12k batch, plus src/gone.ts and a pure-echo batch -> more batches than
    // MAX_CONCURRENT_BATCHES (16), never force-merged
    const more = Array.from({ length: 17 }, (_, idx) => {
      const lines = Array.from({ length: 20 + idx }, (__, lineIdx) => `+export const item_${idx}_${lineIdx} = "${"x".repeat(520)}"`)
      return makePatch(`src/big${idx}/mod.ts`, `@@ -0,0 +1,${lines.length} @@\n${lines.join("\n")}`)
    })
    const bigPatches: FileDiff.Info[] = [
      ...more,
      makePatch("src/e1.ts", "@@ -3,1 +3,1 @@\n-const result = legacyCall(request.tok)\n+const result = modernCall(request.tok, true)"),
      makePatch("src/e2.ts", "@@ -4,1 +4,1 @@\n-const value = legacyCall(session.tok)\n+const value = modernCall(session.tok, true)"),
      makePatch("src/e3.ts", "@@ -5,1 +5,1 @@\n-const output = legacyCall(payload.tok)\n+const output = modernCall(payload.tok, true)"),
      makePatch("src/gone.ts", "@@ -1,3 +0,0 @@\n-export function gone() {\n-  return 1\n-}", { status: "deleted" }),
    ]
    const bigGraph = buildDeterministicGraph({ patches: bigPatches })
    const bigBatches = packReviewBatches(bigGraph)
    expect(bigBatches.length).toBeGreaterThan(MAX_CONCURRENT_BATCHES)
    expect(bigBatches.filter((batch) => batch.isPureEcho)).toHaveLength(1)
    expect(bigBatches.at(-1)!.isPureEcho).toBe(true)
    expect(bigBatches.flatMap((batch) => batch.hunkIds).sort()).toEqual(Object.keys(bigGraph.hunks).sort())
    expect(formatGraphForReview(bigGraph, bigBatches)).toContain('"src/gone.ts":1 (deletes old lines 1-3)')

    const scope: Scope = {
      target: "uncommitted",
      files: bigPatches.map((p) => ({ file: p.file, additions: p.additions, deletions: p.deletions, status: p.status })),
      size: { lines: 300, files: bigPatches.length, tier: "large" },
      patches: bigPatches,
    }
    const prompt = generatePrompt({ target: { kind: "uncommitted" }, guidance: "" }, scope, bigGraph, "rev_fixture")
    expect(prompt).toContain(`in parallel waves of at most ${MAX_CONCURRENT_BATCHES} at a time`)
  })

  test("buildChangeGraph prefers Ripgrep.Service from Effect context (no PATH rg needed) and verifies matches with Tree-sitter", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-review-graph-rg-svc-"))
    try {
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(path.join(dir, "src", "auth.ts"), "export function checkSession(id: string) {\n  return id.length > 0\n}\n")
      await writeFile(
        path.join(dir, "src", "consumer.ts"),
        [
          'import { checkSession } from "./auth"',
          "// comment mentioning checkSession should be rejected by Tree-sitter",
          "export function run(id: string) {",
          "  return checkSession(id)",
          "}",
          "",
        ].join("\n"),
      )

      const patches: FileDiff.Info[] = [
        makePatch(
          "src/auth.ts",
          "@@ -1,3 +1,3 @@\n export function checkSession(id: string) {\n-  return Boolean(id)\n+  return id.length > 0\n }",
        ),
      ]

      let listCalls = 0
      const stubRipgrep = Layer.merge(
        Layer.succeed(Environment.Service, { ...Environment.bare(), local: true }),
        Layer.succeed(Ripgrep.Service, {
          find: () => {
            listCalls += 1
            return Effect.succeed([
              Entry.make({ path: RelativePath.make("src/consumer.ts"), type: "file" }),
            ])
          },
          glob: () => Effect.die("Unexpected glob"),
          grep: () => Effect.die("Caller discovery must not run a content grep"),
        }),
      )

      // Pass path: "" to prove PATH rg is never needed when Ripgrep.Service is in context.
      const graph = await Effect.runPromise(
        buildChangeGraph({ patches, directory: dir, path: "", access: callerAccess(dir) }).pipe(Effect.provide(stubRipgrep)),
      )

      expect(listCalls).toBe(1)
      const callers = Object.values(graph.externalCallers)
      expect(callers.map((caller) => caller.file)).toEqual(["src/consumer.ts", "src/consumer.ts"])
      expect(callers.map((caller) => caller.line)).toEqual([1, 4])

      // 25 exported symbols should authorize 2 groups (20 + 5), then enumerate the candidate files only once.
      const manyLines = Array.from({ length: 25 }, (_, i) => `export function fnExport_${i}() { return ${i} }`)
      await writeFile(path.join(dir, "src", "many.ts"), `${manyLines.join("\n")}\n`)
      const manyPatch = makePatch("src/many.ts", [`@@ -0,0 +1,${manyLines.length} @@`, ...manyLines.map((l) => `+${l}`)].join("\n"), {
        status: "added",
      })
      listCalls = 0
      const checks: string[] = []
      await Effect.runPromise(
        buildChangeGraph({
          patches: [manyPatch], directory: dir, path: "",
          access: { ...callerAccess(dir), canSearch: (pattern) => Effect.sync(() => { checks.push(pattern); return true }) },
        }).pipe(Effect.provide(stubRipgrep)),
      )
      expect(checks).toHaveLength(2)
      expect(listCalls).toBe(1)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("Layer 2 lazy SessionProvenance maps hunks to prompts across line shifts, tags manual edits, and degrades cleanly without messages", () => {
    const dir = "/repo"
    const patches: FileDiff.Info[] = [
      // H1: originally edited in P1, then shifted down to line 40 by P2 -> still matches P1 by added-line hash!
      makePatch("src/auth.ts", "@@ -40,1 +40,2 @@\n export function verify(tok: string) {\n+  if (tok.length < 16) return false"),
      // H2: edited in P2 via write tool
      makePatch("src/config.ts", "@@ -1,1 +1,2 @@\n export const retries = 3\n+export const backoffMs = 250"),
      // H3: edited manually by the human outside any session tool call -> tagged manual
      makePatch("src/manual.ts", "@@ -1,1 +1,1 @@\n-export const note = 'a'\n+export const note = 'hand-edited'"),
    ]

    const messages = [
      { id: "msg_1", type: "user", text: "Tighten token length check in verify" },
      {
        id: "msg_2",
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_1",
            name: "edit",
            state: {
              status: "completed",
              input: {
                path: "/repo/src/auth.ts",
                oldString: "export function verify(tok: string) {",
                newString: "export function verify(tok: string) {\n  if (tok.length < 16) return false",
              },
              content: [{ type: "text", text: "ok" }],
            },
          },
        ],
      },
      { id: "msg_3", type: "user", text: "Add backoffMs config constant" },
      {
        id: "msg_4",
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_2",
            name: "write",
            state: {
              status: "completed",
              input: {
                path: "/repo/src/config.ts",
                content: "export const retries = 3\nexport const backoffMs = 250\n",
              },
              content: [{ type: "text", text: "ok" }],
            },
          },
        ],
      },
      // /review command itself should not become a provenance prompt
      { id: "msg_5", type: "user", text: "/review uncommitted" },
    ] as unknown as SessionMessage.Info[]

    const graph = buildDeterministicGraph({ patches, messages, directory: dir })
    const authHunk = Object.values(graph.hunks).find((h) => h.file === "src/auth.ts")!
    const configHunk = Object.values(graph.hunks).find((h) => h.file === "src/config.ts")!
    const manualHunk = Object.values(graph.hunks).find((h) => h.file === "src/manual.ts")!

    expect(authHunk.provenance).toMatchObject({ kind: "session", promptIndex: 1, tool: "edit" })
    expect(configHunk.provenance).toMatchObject({ kind: "session", promptIndex: 2, tool: "write" })
    expect(manualHunk.provenance).toEqual({ kind: "manual" })

    const rendered = formatGraphForReview(graph, packReviewBatches(graph))
    expect(rendered).toContain("session-prompts (factual attribution only")
    expect(rendered).toContain('P1: "Tighten token length check in verify"')
    expect(rendered).toContain('P2: "Add backoffMs config constant"')
    expect(rendered).toContain('"src/auth.ts":40-41 [P1]')
    expect(rendered).toContain('"src/manual.ts":1-1 [manual]')

    // Without messages (CI/PR), provenance is cleanly omitted (progressive enhancement)
    const noSession = buildDeterministicGraph({ patches })
    expect(Object.values(noSession.hunks).every((h) => h.provenance === undefined)).toBe(true)
  })

  test("Track 1 structured tools validate hunk/caller anchors, paginate callers, deduplicate & sort findings, and wire into prompt", async () => {
    const patches: FileDiff.Info[] = [
      makePatch(
        "src/auth.ts",
        "@@ -1,3 +1,3 @@\n-export function checkAuth(tok: string) {\n+export function checkAuth(tok: string, strict: boolean) {\n   return tok.length > 0\n }",
      ),
    ]
    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/auth.ts": {
          definitions: [{ name: "checkAuth", startLine: 1, endLine: 3, nameLine: 1, exported: true }],
          references: [],
        },
      },
      externalCallers: [
        { id: "E1", file: "src/legacy-a.ts", line: 10, symbol: "checkAuth", snippet: "checkAuth(a)" },
        { id: "E2", file: "src/legacy-b.ts", line: 20, symbol: "checkAuth", snippet: "checkAuth(b)" },
      ],
    })
    const batches = packReviewBatches(graph)
    const store = createReviewStore()
    expect(store.hasRuns()).toBe(false)
    const parentSessionID = SessionID.make("ses_review_tools_parent")
    const workerSessionID = SessionID.make("ses_review_tools_worker")
    const run = store.register({ graph, batches, parentSessionID })
    run.assignBatch("B1", workerSessionID)
    expect(store.hasRuns()).toBe(true)
    const [getBatch, getCallers, submitBatch, getResults] = makeReviewTools(store)
    const toolCtx = { sessionID: parentSessionID } as never
    const workerCtx = { sessionID: workerSessionID } as never

    // 0. review_get_batch returns BatchHunkPayload discriminated union (inline for surgical hunks)
    const batchRes = JSON.parse(
      (await Effect.runPromise(getBatch.execute({ reviewId: run.reviewId, batchId: "B1" }, toolCtx))).output!,
    )
    expect(batchRes.ok).toBe(true)
    expect(batchRes.hunks).toHaveLength(1)
    expect(Schema.is(BatchHunkPayload)(batchRes.hunks[0])).toBe(true)
    expect(batchRes.hunks[0].kind).toBe("inline")
    expect(batchRes.hunks[0].id).toBe("H1")
    expect(batchRes.hunks[0].added).toContain("export function checkAuth(tok: string, strict: boolean) {")
    expect(batchRes.externalCallerTotal).toBe(2)

    // Whole-file additions and oversized hunks emit kind: "read-from-disk" instead of JSON-escaping bulk content
    const addedGraph = buildDeterministicGraph({
      patches: [
        makePatch("src/brand-new.ts", "@@ -0,0 +1,2 @@\n+export const a = 1\n+export const b = 2", { status: "added" }),
      ],
    })
    const addedBatches = packReviewBatches(addedGraph)
    const addedRun = store.register({ graph: addedGraph, batches: addedBatches, parentSessionID })
    const addedRes = JSON.parse(
      (await Effect.runPromise(getBatch.execute({ reviewId: addedRun.reviewId, batchId: addedBatches[0]!.id }, toolCtx)))
        .output!,
    )
    expect(Schema.is(BatchHunkPayload)(addedRes.hunks[0])).toBe(true)
    expect(addedRes.hunks[0].kind).toBe("read-from-disk")
    expect(addedRes.hunks[0].reason).toBe("added-file")
    expect(addedRes.hunks[0].added).toBeUndefined()

    // A large deleted hunk is header-only by default (its lines are gone from disk) but includeLarge returns them
    const deletedLines = Array.from({ length: 200 }, (_, idx) => `-export const dead${idx} = ${idx}`)
    const deletedGraph = buildDeterministicGraph({
      patches: [
        makePatch("src/removed.ts", [`@@ -1,${deletedLines.length} +0,0 @@`, ...deletedLines].join("\n"), {
          status: "deleted",
        }),
      ],
    })
    const deletedBatches = packReviewBatches(deletedGraph)
    const deletedRun = store.register({ graph: deletedGraph, batches: deletedBatches, parentSessionID })
    const deletedBatchId = deletedBatches[0]!.id
    const deletedRes = JSON.parse(
      (await Effect.runPromise(getBatch.execute({ reviewId: deletedRun.reviewId, batchId: deletedBatchId }, toolCtx)))
        .output!,
    )
    expect(deletedRes.hunks[0].kind).toBe("read-from-disk")
    expect(deletedRes.hunks[0].reason).toBe("large-hunk")
    expect(deletedRes.hunks[0].status).toBe("deleted")
    const fullDeletedRes = JSON.parse(
      (
        await Effect.runPromise(
          getBatch.execute({ reviewId: deletedRun.reviewId, batchId: deletedBatchId, includeLarge: true }, toolCtx),
        )
      ).output!,
    )
    expect(fullDeletedRes.hunks[0].kind).toBe("inline")
    expect(fullDeletedRes.hunks[0].removed).toHaveLength(200)
    expect(fullDeletedRes.hunks[0].truncated).toBeUndefined()

    // 1. review_get_callers supports filtering and pagination
    const callersRes = JSON.parse(
      (
        await Effect.runPromise(
          getCallers.execute({ reviewId: run.reviewId, symbol: "checkAuth", offset: 1, limit: 1 }, toolCtx),
        )
      ).output!,
    )
    expect(callersRes.ok).toBe(true)
    expect(callersRes.total).toBe(2)
    expect(callersRes.callers).toHaveLength(1)
    expect(callersRes.callers[0].id).toBe("E2")

    // 2. review_submit_batch rejects hallucinated targetId and mismatched file paths
    const badRes = JSON.parse(
      (
        await Effect.runPromise(
          submitBatch.execute(
            {
              reviewId: run.reviewId,
              batchId: "B1",
              tracksEvaluated: ["security"],
              tags: ["security"],
              risk: "high",
              findings: [
                {
                  targetId: "H999",
                  file: "src/auth.ts",
                  line: 1,
                  track: "security",
                  severity: "CRITICAL",
                  confidence: 95,
                  title: "Bogus hunk",
                  problem: "Does not exist",
                  suggestion: "N/A",
                },
                {
                  targetId: "E1",
                  file: "src/wrong-file.ts",
                  line: 10,
                  track: "business logic",
                  severity: "WARNING",
                  confidence: 90,
                  title: "Wrong file",
                  problem: "Mismatched path",
                  suggestion: "Fix path",
                },
                {
                  targetId: "H1",
                  file: "src/auth.ts",
                  line: 999,
                  track: "business logic",
                  severity: "WARNING",
                  confidence: 90,
                  title: "Out of range line",
                  problem: "Line 999 is not in H1 (1-3)",
                  suggestion: "Use line 1-3",
                },
              ],
            },
            workerCtx,
          ),
        )
      ).output!,
    )
    expect(badRes.ok).toBe(false)
    expect(badRes.errors).toHaveLength(3)
    expect(badRes.validHunkIds).toEqual(["H1"])
    expect(badRes.validExternalCallerIds).toEqual(["E1", "E2"])

    // 3. review_submit_batch accepts valid hunkId + externalCallerId findings; review_get_results sorts CRITICAL first
    const goodRes = JSON.parse(
      (
        await Effect.runPromise(
          submitBatch.execute(
            {
              reviewId: run.reviewId,
              batchId: "B1",
              tracksEvaluated: ["security", "business logic"],
              tags: ["security", "business logic"],
              risk: "high",
              findings: [
                {
                  targetId: "H1",
                  file: "src/auth.ts",
                  line: 1,
                  track: "business logic",
                  severity: "WARNING",
                  confidence: 85,
                  title: "Missing strict check",
                  problem: "strict flag is ignored in body",
                  suggestion: "Check strict before returning",
                },
                {
                  targetId: "E1",
                  file: "src/legacy-a.ts",
                  line: 10,
                  track: "security",
                  severity: "CRITICAL",
                  confidence: 95,
                  title: "Unchanged caller omits strict arg",
                  problem: "legacy-a.ts calls checkAuth with 1 arg",
                  suggestion: "Pass strict: true",
                },
              ],
            },
            workerCtx,
          ),
        )
      ).output!,
    )
    expect(goodRes.ok).toBe(true)
    expect(goodRes.acceptedFindings).toBe(2)

    // 3b. Re-registering the same patches must not reuse the earlier run's ID or its submissions.
    const rerun = store.register({ graph, batches, parentSessionID })
    expect(rerun.reviewId).not.toBe(run.reviewId)
    expect(store.get(run.reviewId)).toBe(run)
    expect(rerun.submissions.size).toBe(0)
    expect(run.submissions.size).toBe(1)

    const results = JSON.parse(
      (await Effect.runPromise(getResults.execute({ reviewId: run.reviewId }, toolCtx))).output!,
    )
    expect(results.ok).toBe(true)
    expect(results.submittedBatches).toEqual(["B1"])
    expect(results.missingBatches).toEqual([])
    expect(results.findings.map((f: { severity: string }) => f.severity)).toEqual(["CRITICAL", "WARNING"])

    // 4. generatePrompt wires reviewId and structured tool instructions when reviewId is supplied
    const scope: Scope = {
      target: "uncommitted",
      files: patches.map((p) => ({ file: p.file, additions: p.additions, deletions: p.deletions, status: p.status })),
      size: { lines: 120, files: 1, tier: "medium" },
      patches,
    }
    const prompt = generatePrompt(
      { target: { kind: "uncommitted" }, guidance: "" },
      scope,
      graph,
      run.reviewId,
    )
    expect(prompt).toContain(`reviewId=${run.reviewId}`)
    expect(prompt).toContain("review_get_batch")
    expect(prompt).toContain("review_submit_batch")
    expect(prompt).toContain("review_get_callers")
    expect(prompt).toContain("review_get_results")

    // 4b. Post-fan-out synthesis prompt & zero-token clean approval formatter
    const synthesis = formatManualReviewSynthesisPrompt({
      scope,
      graph,
      summary: results,
      unindexed: ["assets/logo.png"],
      guidance: "Focus on auth",
    })
    expect(synthesis).toContain("Do NOT re-spawn batch sub-agents")
    expect(synthesis).toContain("Unchanged caller omits strict arg")
    expect(synthesis).toContain("`assets/logo.png`")
    expect(synthesis).toContain("Fix all issues")

    const cleanReport = formatCleanApprovalReport({
      scope,
      summary: { ...results, findings: [] },
    })
    expect(cleanReport).toContain("No issues found.")
    expect(cleanReport).toContain("**APPROVE**")

    // 5. review_get_batch collapses byte-for-byte identical echo hunks within a batch,
    // preserves full lines for structurally similar hunks with differing identifiers/literals (outlier scanning),
    // and keeps an in-batch representative when an echo class is split across batches.
    const identicalEchoPatches: FileDiff.Info[] = [
      makePatch("src/i1.ts", "@@ -2,1 +2,1 @@\n-const result = oldFn(req.tok)\n+const result = newFn(req.tok, true)"),
      makePatch("src/i2.ts", "@@ -3,1 +3,1 @@\n-const result = oldFn(req.tok)\n+const result = newFn(req.tok, true)"),
      makePatch("src/i3.ts", "@@ -4,1 +4,1 @@\n-const result = oldFn(req.tok)\n+const result = newFn(req.tok, true)"),
    ]
    const identicalGraph = buildDeterministicGraph({ patches: identicalEchoPatches })
    const identicalBatches = packReviewBatches(identicalGraph)
    const identicalRun = store.register({ graph: identicalGraph, batches: identicalBatches, parentSessionID })
    const identicalRes = JSON.parse(
      (
        await Effect.runPromise(
          getBatch.execute({ reviewId: identicalRun.reviewId, batchId: identicalBatches[0]!.id }, toolCtx),
        )
      ).output!,
    )
    expect(identicalRes.ok).toBe(true)
    expect(identicalRes.isPureEcho).toBe(true)
    expect(identicalRes.hunks).toHaveLength(3)
    expect(identicalRes.hunks[0].added).toBeDefined()
    expect(identicalRes.hunks[1].echoOf).toBe(identicalRes.hunks[0].id)
    expect(identicalRes.hunks[1].added).toBeUndefined()
    expect(identicalRes.hunks[2].echoOf).toBe(identicalRes.hunks[0].id)

    // Cross-batch split: every split batch must retain full lines for its own first identical hunk
    const splitBatches = packReviewBatches(identicalGraph, { targetChars: 120 })
    expect(splitBatches.length).toBeGreaterThan(1)
    const splitRun = store.register({ graph: identicalGraph, batches: splitBatches, parentSessionID })
    for (const batch of splitBatches) {
      const splitRes = JSON.parse(
        (await Effect.runPromise(getBatch.execute({ reviewId: splitRun.reviewId, batchId: batch.id }, toolCtx)))
          .output!,
      )
      expect(splitRes.hunks[0].added).toBeDefined()
      expect(splitRes.hunks[0].echoOf).toBeUndefined()
    }

    // Structurally similar echo hunks with differing identifiers/literals must keep full lines for outlier scanning
    const variantEchoPatches: FileDiff.Info[] = [
      makePatch("src/e1.ts", "@@ -2,1 +2,1 @@\n-const result = oldFn(request.tok)\n+const result = newFn(request.tok, true)"),
      makePatch("src/e2.ts", "@@ -3,1 +3,1 @@\n-const value = oldFn(session.tok)\n+const value = newFn(session.tok, true)"),
      makePatch("src/e3.ts", "@@ -4,1 +4,1 @@\n-const output = oldFn(payload.tok)\n+const output = newFn(payload.tok, false)"),
    ]
    const variantGraph = buildDeterministicGraph({ patches: variantEchoPatches })
    const variantBatches = packReviewBatches(variantGraph)
    const variantRun = store.register({ graph: variantGraph, batches: variantBatches, parentSessionID })
    const variantRes = JSON.parse(
      (
        await Effect.runPromise(
          getBatch.execute({ reviewId: variantRun.reviewId, batchId: variantBatches[0]!.id }, toolCtx),
        )
      ).output!,
    )
    expect(variantRes.ok).toBe(true)
    expect(variantRes.isPureEcho).toBe(true)
    expect(variantRes.hunks).toHaveLength(3)
    expect(variantRes.hunks.every((h: { added?: string[]; echoOf?: string }) => Array.isArray(h.added) && !h.echoOf)).toBe(
      true,
    )
  })

  test("createReviewStore never evicts the run just registered and evicts the least recently used active run", () => {
    const graph = buildDeterministicGraph({
      patches: [
        makePatch(
          "src/auth.ts",
          "@@ -1,2 +1,2 @@\n-export function checkAuth(tok: string) {\n+export function checkAuth(tok: string, strict: boolean) {\n   return tok.length > 0",
        ),
      ],
    })
    const batches = packReviewBatches(graph)
    const store = createReviewStore()
    const active = Array.from({ length: 16 }, () => store.register({ graph, batches }))
    const current = store.register({ graph, batches: [] })

    expect(store.get(current.reviewId)).toBeDefined()
    expect(store.get(active[0]!.reviewId)).toBeUndefined()
  })

  test("harness child prompts inline the batch payload, synthesis inlines bounded snippets and drops weak suggestions, and RPC summaries cap edges", async () => {
    const patches: FileDiff.Info[] = [
      makePatch(
        "src/auth.ts",
        "@@ -1,3 +1,3 @@\n-export function checkAuth(tok: string) {\n+export function checkAuth(tok: string, strict: boolean) {\n   return tok.length > 0\n }",
      ),
    ]
    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/auth.ts": {
          definitions: [{ name: "checkAuth", startLine: 1, endLine: 3, nameLine: 1, exported: true }],
          references: [],
        },
      },
      externalCallers: [{ id: "E1", file: "src/legacy-a.ts", line: 10, symbol: "checkAuth", snippet: "checkAuth(a)" }],
    })
    const batches = packReviewBatches(graph)
    const store = createReviewStore()
    const run = store.register({ graph, batches, parentSessionID: SessionID.make("ses_review_synthesis_parent") })
    const workerSessionID = SessionID.make("ses_review_synthesis_worker")
    run.assignBatch(batches[0]!.id, workerSessionID)
    const scope: Scope = {
      target: "uncommitted",
      files: patches.map((p) => ({ file: p.file, additions: p.additions, deletions: p.deletions, status: p.status })),
      size: { lines: 3, files: 1, tier: "small" },
      patches,
    }

    // 1. The child prompt carries the parsed diff and callers inline, so no `review_get_batch` turn is required.
    const prompt = formatBatchSubAgentPrompt({ reviewId: run.reviewId, run, batch: batches[0]!, scope })
    expect(prompt).toContain("already parsed from memory")
    expect(prompt).toContain("- export function checkAuth(tok: string) {")
    expect(prompt).toContain("+ export function checkAuth(tok: string, strict: boolean) {")
    expect(prompt).toContain('E1 "src/legacy-a.ts":10 ["checkAuth"]')
    expect(prompt).toContain("## Exploration Budget")
    expect(prompt).toContain("do NOT run repo-wide `shell` or `grep` sweeps")
    expect(prompt).toContain("~12–15 steps")
    expect(prompt).toContain("review_submit_batch")
    expect(prompt).not.toContain("1. Call `review_get_batch`")

    // Only callers beyond the inline limit fall back to `review_get_callers`.
    const manyCallers = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/auth.ts": {
          definitions: [{ name: "checkAuth", startLine: 1, endLine: 3, nameLine: 1, exported: true }],
          references: [],
        },
      },
      externalCallers: Array.from({ length: 12 }, (_, idx) => ({
        id: `E${idx + 1}`,
        file: `src/caller-${idx + 1}.ts`,
        line: idx + 1,
        symbol: "checkAuth",
        snippet: `checkAuth(${idx + 1})`,
      })),
    })
    const manyRun = store.register({ graph: manyCallers, batches: packReviewBatches(manyCallers) })
    const overflowPrompt = formatBatchSubAgentPrompt({
      reviewId: manyRun.reviewId,
      run: manyRun,
      batch: manyRun.batches[0]!,
      scope,
    })
    expect(overflowPrompt).toContain("remaining 2")
    expect(overflowPrompt).toContain("review_get_callers")

    // A large deleted hunk points the child at `review_get_batch` + `includeLarge` instead of a file that is gone.
    const deadLines = Array.from({ length: 200 }, (_, idx) => `-export const dead${idx} = ${idx}`)
    const deadGraph = buildDeterministicGraph({
      patches: [
        makePatch("src/removed.ts", [`@@ -1,${deadLines.length} +0,0 @@`, ...deadLines].join("\n"), {
          status: "deleted",
        }),
      ],
    })
    const deadRun = store.register({ graph: deadGraph, batches: packReviewBatches(deadGraph) })
    const deletedPrompt = formatBatchSubAgentPrompt({
      reviewId: deadRun.reviewId,
      run: deadRun,
      batch: deadRun.batches[0]!,
      scope,
    })
    expect(deletedPrompt).toContain("includeLarge: true")
    expect(deletedPrompt).toContain('hunkId: "H1", includeLarge: true')
    expect(deletedPrompt).toContain("nextRemovedOffset")
    expect(deletedPrompt).not.toContain("Large hunk: read it from disk")

    // 2. Synthesis inlines a bounded snippet per candidate and drops SUGGESTION findings below the floor.
    const [, , submitBatch] = makeReviewTools(store)
    const submit = (findings: readonly Record<string, unknown>[]) =>
      submitBatch.execute(
        {
          reviewId: run.reviewId,
          batchId: batches[0]!.id,
          tracksEvaluated: ["security"],
          tags: [],
          risk: "low",
          findings,
        } as never,
        { sessionID: workerSessionID } as never,
      )
    await Effect.runPromise(
      submit([
        {
          targetId: "H1",
          file: "src/auth.ts",
          line: 1,
          track: "security",
          severity: "SUGGESTION",
          confidence: 80,
          title: "Keep high suggestion",
          problem: "Real but optional",
          suggestion: "Consider it",
        },
        {
          targetId: "H1",
          file: "src/auth.ts",
          line: 1,
          track: "business logic",
          severity: "SUGGESTION",
          confidence: MIN_SYNTHESIS_SUGGESTION_CONFIDENCE - 25,
          title: "Drop weak suggestion",
          problem: "Speculative",
          suggestion: "Ignore",
        },
        {
          targetId: "H1",
          file: "src/auth.ts",
          line: 1,
          track: "business logic",
          severity: "WARNING",
          confidence: 30,
          title: "Keep low-confidence warning",
          problem: "Still worth surfacing",
          suggestion: "Inspect",
        },
        {
          targetId: "E1",
          file: "src/legacy-a.ts",
          line: 10,
          track: "security",
          severity: "CRITICAL",
          confidence: 95,
          title: "Caller contract break",
          problem: "Legacy caller misses strict",
          suggestion: "Update caller",
        },
      ]),
    )
    const summary = summarizeReviewRun(run)
    const synthesis = formatManualReviewSynthesisPrompt({ scope, graph, summary, unindexed: [] })
    expect(synthesis).toContain("Keep high suggestion")
    expect(synthesis).not.toContain("Drop weak suggestion")
    expect(synthesis).toContain("Keep low-confidence warning")
    expect(synthesis).toContain(
      `1 SUGGESTION finding(s) below ${MIN_SYNTHESIS_SUGGESTION_CONFIDENCE}% confidence were omitted`,
    )
    expect(synthesis).toContain('**Diff snippet** ("src/auth.ts")')
    expect(synthesis).toContain("- export function checkAuth(tok: string) {")
    expect(synthesis).toContain('**Caller snippet** ("src/legacy-a.ts":10 ["checkAuth"])')
    expect(synthesis).toContain("checkAuth(a)")
    expect(synthesis).toContain("Reconcile candidate findings primarily from the inlined snippets")
    expect(synthesis).toContain("Do NOT re-read every high-confidence finding from disk one file at a time")
    expect(synthesis).toContain("prefer multi-file/multi-hunk `patch` calls")
    expect(synthesis).toContain("delegate independent file groups to sub-agents")

    // 3. Live graph summaries cap per-batch edges so `graphUpdated` SSE payloads stay bounded.
    const hunkId = Object.keys(graph.hunks)[0]!
    const extraEdges = Array.from({ length: MAX_EDGES_PER_BATCH + 5 }, (_, idx) => ({
      fromId: hunkId,
      toId: `H${idx + 2}`,
      kind: "def-use" as const,
    }))
    const cappedGraph: ChangeGraph = { ...graph, edges: [...graph.edges, ...extraEdges] }
    const [batchSummary] = buildBatchSummaries(cappedGraph, batches)
    expect(batchSummary!.edges).toHaveLength(MAX_EDGES_PER_BATCH)
  })

  test("generatePrompt lists unindexed files and delegates by batch only with a bound review ID", () => {
    const patches: FileDiff.Info[] = [
      makePatch("src/one.ts", "@@ -1,1 +1,1 @@\n-const limit = 10\n+const limit = 20"),
    ]
    const graph = buildDeterministicGraph({ patches })
    expect(packReviewBatches(graph)).toHaveLength(1)

    const files = [
      ...patches.map((p) => ({ file: p.file, additions: p.additions, deletions: p.deletions, status: p.status })),
      { file: "src/huge.ts", additions: 9000, deletions: 0, status: "modified" as const },
    ]
    const scope: Scope = { target: "uncommitted", files, size: { lines: 2, files: 2, tier: "small" }, patches }
    const args = { target: { kind: "uncommitted" as const }, guidance: "" }

    // Review depth follows the input: even a single-batch change is delegated, because the batch is already sized to
    // the reviewing model's context and reviewing it in a sub-agent uses the available parallelism.
    const single = generatePrompt(args, scope, graph, "rev_fixture")
    expect(single).toContain("2. Spawn one sub-agent per review batch in the Semantic Change Graph")
    expect(single).not.toContain("sub-agent per track")
    expect(single).toContain('unindexed-files (changed, but without parsed hunks, so in no batch):\n- "src/huge.ts"')
    expect(single).toContain("The files under `unindexed-files` in the Semantic Change Graph belong to no batch")

    const fallback = generatePrompt(args, scope, graph)
    expect(fallback).toContain("Spawn one sub-agent per track")
    expect(fallback).toContain('unindexed-files (changed, but without parsed hunks, so in no batch):\n- "src/huge.ts"')
    expect(fallback).not.toMatch(/\breview_(get|submit)_/)
  })

  test("packReviewBatches splits an oversized connected component via topological foundation/sink/echo peeling under targetChars with 100% hunk coverage", () => {
    const patches: FileDiff.Info[] = [
      // Two hunks in src/auth.ts (~768 chars total <= 1000 targetChars -> must stay together in one foundation batch)
      makePatch(
        "src/auth.ts",
        [
          "@@ -1,2 +1,3 @@",
          "-export function verifyToken(raw: string) {",
          "+export function verifyToken(raw: string, strict: boolean) {",
          `+  ${pad("authHead")}`,
          "   return raw.length > 0",
          "@@ -20,1 +21,2 @@",
          "-  return raw.trim().length > 0",
          `+  ${pad("authTail")}`,
          "+  return strict ? raw.trim().length > 8 : raw.trim().length > 0",
        ].join("\n"),
      ),
      // Second foundation file calling verifyToken and called by py/check_auth.py (~718 chars -> foundation total ~1486 > 1000 -> splits by file locality)
      makePatch(
        "src/session.ts",
        [
          "@@ -1,1 +1,4 @@",
          "-export function createSession(tok: string) {",
          "+export function createSession(tok: string, strict: boolean) {",
          `+  ${pad("sessionLineA")}`,
          `+  ${pad("sessionLineB")}`,
          "+  return verifyToken(tok, strict)",
        ].join("\n"),
      ),
      // Leaf / sink consumers across Go, Python (no test_ prefix), and a non-test TS UI page: zero outgoing def-use/rename/external-caller edges
      makePatch(
        "pkg/auth/verify_test.go",
        [
          "@@ -5,1 +5,2 @@",
          '-if !verifyToken("abc") { t.Fail() }',
          '+if !verifyToken("abc", true) { t.Fail() }',
          `+${pad("goPadA", 140)}`,
        ].join("\n"),
      ),
      makePatch(
        "py/check_auth.py",
        ["@@ -5,1 +5,2 @@", "-assert createSession('abc')", "+assert createSession('abc', True)", `+${pad("pyPadB", 140)}`].join("\n"),
      ),
      makePatch(
        "src/pages/login-card.tsx",
        ["@@ -10,1 +10,2 @@", "-return verifyToken('flow')", "+return verifyToken('flow', true)", `+${pad("leafPadC", 140)}`].join("\n"),
      ),
      // Three identical-shape echo call sites inside the SAME connected component (linked via verifyToken)
      makePatch("src/echo1.ts", "@@ -3,1 +3,1 @@\n-const result = verifyToken(request.token)\n+const result = verifyToken(request.token, true)"),
      makePatch("src/echo2.ts", "@@ -4,1 +4,1 @@\n-const output = verifyToken(context.token)\n+const output = verifyToken(context.token, true)"),
      makePatch("src/echo3.ts", "@@ -5,1 +5,1 @@\n-const answer = verifyToken(payload.token)\n+const answer = verifyToken(payload.token, true)"),
    ]

    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/auth.ts": {
          definitions: [{ name: "verifyToken", startLine: 1, endLine: 30, nameLine: 1, exported: true }],
          references: [],
        },
        "src/session.ts": {
          definitions: [{ name: "createSession", startLine: 1, endLine: 10, nameLine: 1, exported: true }],
          references: [{ name: "verifyToken", line: 4 }],
        },
        "pkg/auth/verify_test.go": {
          definitions: [{ name: "TestVerifyToken", startLine: 4, endLine: 8, nameLine: 4, exported: true }],
          references: [{ name: "verifyToken", line: 5 }],
        },
        "py/check_auth.py": {
          definitions: [{ name: "check_session_flow", startLine: 4, endLine: 8, nameLine: 4, exported: true }],
          references: [{ name: "createSession", line: 5 }],
        },
        "src/pages/login-card.tsx": {
          definitions: [{ name: "LoginCard", startLine: 9, endLine: 15, nameLine: 9, exported: true }],
          references: [{ name: "verifyToken", line: 10 }],
        },
      },
    })

    // Confirm everything forms ONE single connected component before packing
    expect(graph.components).toHaveLength(1)
    expect(Object.values(graph.shapeClasses).filter((cls) => cls.isEcho)).toHaveLength(1)

    const targetChars = 1000
    const batches = packReviewBatches(graph, { targetChars })

    // Every batch conforms to ReviewBatch Effect Schema and respects targetChars
    expect(batches).toHaveLength(4)
    for (const batch of batches) {
      expect(Schema.is(ReviewBatch)(batch)).toBe(true)
      expect(batch.estimatedChars).toBeLessThanOrEqual(targetChars)
    }

    // Strict 100% hunk coverage (every hunk appears in exactly one batch)
    const allBatchHunks = batches.flatMap((b) => b.hunkIds)
    expect(new Set(allBatchHunks).size).toBe(allBatchHunks.length)
    expect([...allBatchHunks].sort()).toEqual(Object.keys(graph.hunks).sort())

    // Pure-echo hunks are peeled into a trailing pure-echo batch
    const echoBatches = batches.filter((b) => b.isPureEcho)
    expect(echoBatches).toHaveLength(1)
    expect(batches.at(-1)!.isPureEcho).toBe(true)
    expect([...echoBatches[0]!.files].sort()).toEqual(["src/echo1.ts", "src/echo2.ts", "src/echo3.ts"])

    // Topological peeling orders foundation batches before sink/leaf batches with zero path regexes
    const nonEchoBatches = batches.filter((b) => !b.isPureEcho)
    expect(nonEchoBatches.map((b) => [...b.files].sort())).toEqual([
      ["src/auth.ts"],
      ["src/session.ts"],
      ["pkg/auth/verify_test.go", "py/check_auth.py", "src/pages/login-card.tsx"],
    ])

    // Single file under targetChars (src/auth.ts with 2 hunks) is never split across batches
    const authBatch = nonEchoBatches[0]!
    const authHunkIds = Object.values(graph.hunks)
      .filter((h) => h.file === "src/auth.ts")
      .map((h) => h.id)
    expect(authHunkIds).toHaveLength(2)
    expect(authBatch.hunkIds).toEqual(authHunkIds)

    // Cross-batch causal edges remain visible in formatted output with peer batch/file annotation
    const formatted = formatGraphForReview(graph, batches)
    expect(formatted).toContain('(B1:"src/auth.ts") --def-use:verifyToken--&gt;')
    expect(formatted).toContain('--def-use:verifyToken--&gt; H3 (B2:"src/session.ts")')
  })

  test("packReviewBatches places renamed module hunks in foundation ahead of sink import updates", () => {
    const patches: FileDiff.Info[] = [
      makePatch(
        "src/sessionAuth.ts",
        [
          "@@ -1,2 +1,4 @@",
          "-// oldAuth module",
          "+// sessionAuth module",
          `+${pad("renameA", 220)}`,
          `+${pad("renameB", 220)}`,
          " export const ok = true",
        ].join("\n"),
        { oldFile: "src/oldAuth.ts" },
      ),
      makePatch("src/alphaImporter.ts", '@@ -1,1 +1,1 @@\n-import { ok } from "./oldAuth"\n+import { ok } from "./sessionAuth"'),
      makePatch("src/betaImporter.ts", '@@ -1,1 +1,2 @@\n-import { ok } from "./oldAuth"\n+import { ok } from "./sessionAuth"\n+export const ready = ok'),
    ]

    const graph = buildDeterministicGraph({ patches })
    expect(graph.components).toHaveLength(1)
    expect(graph.edges.filter((edge) => edge.kind === "rename")).toHaveLength(2)

    // Alphabetically alphaImporter/betaImporter sort before sessionAuth, so foundation-first order must place sessionAuth first.
    const batches = packReviewBatches(graph, { targetChars: 600 })
    expect(batches).toHaveLength(2)
    expect(batches[0]!.files).toEqual(["src/sessionAuth.ts"])
    expect([...batches[1]!.files].sort()).toEqual(["src/alphaImporter.ts", "src/betaImporter.ts"])
    for (const batch of batches) {
      expect(Schema.is(ReviewBatch)(batch)).toBe(true)
      expect(batch.estimatedChars).toBeLessThanOrEqual(600)
    }
  })

  test("packReviewBatches splits a single file that alone exceeds targetChars across batches under targetChars", () => {
    const oversizedSingleFile = buildDeterministicGraph({
      patches: [
        makePatch(
          "src/mega.ts",
          [
            "@@ -1,1 +1,2 @@",
            "-export function megaFn() {",
            "+export function megaFn(a: number) {",
            `+  ${pad("mega1", 320)}`,
            "@@ -20,1 +21,1 @@",
            "-  return 1",
            `+  ${pad("mega2", 320)}`,
            "@@ -40,1 +42,1 @@",
            "-  return 2",
            `+  ${pad("mega3", 320)}`,
          ].join("\n"),
        ),
      ],
      fileSymbols: {
        "src/mega.ts": {
          definitions: [{ name: "megaFn", startLine: 1, endLine: 50, nameLine: 1, exported: true }],
          references: [],
        },
      },
    })
    expect(oversizedSingleFile.components).toHaveLength(1)
    const megaBatches = packReviewBatches(oversizedSingleFile, { targetChars: 500 })
    expect(megaBatches).toHaveLength(3)
    for (const batch of megaBatches) {
      expect(Schema.is(ReviewBatch)(batch)).toBe(true)
      expect(batch.estimatedChars).toBeLessThanOrEqual(500)
    }
    expect(megaBatches.flatMap((b) => b.hunkIds).sort()).toEqual(Object.keys(oversizedSingleFile.hunks).sort())
  })

  test("packReviewBatches classifies external-caller-only hunks as foundation and routes external callers only to their defining batch", () => {
    const patches: FileDiff.Info[] = [
      makePatch(
        "src/auth.ts",
        [
          "@@ -1,2 +1,4 @@",
          "-export function verifyToken(raw: string) {",
          "+export function verifyToken(raw: string, strict: boolean) {",
          `+  ${pad("authPayloadA", 320, "y")}`,
          `+  ${pad("authPayloadB", 320, "y")}`,
          "   return raw.length > 0",
        ].join("\n"),
      ),
      makePatch(
        "src/session.ts",
        [
          "@@ -1,1 +1,4 @@",
          "-export function createSession(tok: string) {",
          "+export function createSession(tok: string, strict: boolean) {",
          `+  ${pad("sessionPayloadA", 320, "y")}`,
          `+  ${pad("sessionPayloadB", 320, "y")}`,
          "+  return verifyToken(tok, strict)",
        ].join("\n"),
      ),
      // Non-test leaf consumer calling only verifyToken: src/session.ts has zero in-diff outgoing edges, only external-caller E3.
      makePatch("src/cli-entry.ts", ["@@ -3,1 +3,1 @@", "-verifyToken('a')", "+verifyToken('a', true)"].join("\n")),
      makePatch("src/c1.ts", "@@ -2,1 +2,1 @@\n-const result = verifyToken(request.token)\n+const result = verifyToken(request.token, true)"),
      makePatch("src/c2.ts", "@@ -2,1 +2,1 @@\n-const output = verifyToken(context.token)\n+const output = verifyToken(context.token, true)"),
      makePatch("src/c3.ts", "@@ -2,1 +2,1 @@\n-const answer = verifyToken(payload.token)\n+const answer = verifyToken(payload.token, true)"),
    ]

    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/auth.ts": {
          definitions: [{ name: "verifyToken", startLine: 1, endLine: 10, nameLine: 1, exported: true }],
          references: [],
        },
        "src/session.ts": {
          definitions: [{ name: "createSession", startLine: 1, endLine: 10, nameLine: 1, exported: true }],
          references: [{ name: "verifyToken", line: 4 }],
        },
        "src/cli-entry.ts": {
          definitions: [],
          references: [{ name: "verifyToken", line: 3 }],
        },
      },
      externalCallers: [
        { id: "E1", file: "src/legacy-api.ts", line: 14, symbol: "verifyToken", snippet: "verifyToken(hdr)" },
        { id: "E2", file: "src/legacy-rpc.ts", line: 28, symbol: "verifyToken", snippet: "verifyToken(meta.tok)" },
        { id: "E3", file: "src/worker.ts", line: 42, symbol: "createSession", snippet: "createSession(job.tok)" },
      ],
    })

    // All hunks + all 3 external callers belong to one single connected component before splitting
    expect(graph.components).toHaveLength(1)
    expect([...graph.components[0]!.externalCallerIds].sort()).toEqual(["E1", "E2", "E3"])

    const batches = packReviewBatches(graph, { targetChars: 900 })
    const authBatch = batches.find((b) => b.files.includes("src/auth.ts"))!
    const sessionBatch = batches.find((b) => b.files.includes("src/session.ts"))!
    const sinkBatch = batches.find((b) => b.files.includes("src/cli-entry.ts"))!
    const echoBatch = batches.find((b) => b.isPureEcho)!

    // Every batch is distinct (session stays foundation via E3 instead of merging with cli-entry), conforms to schema, and stays under targetChars
    expect(new Set([authBatch.id, sessionBatch.id, sinkBatch.id, echoBatch.id]).size).toBe(4)
    expect(batches.map((b) => b.id)).toEqual([authBatch.id, sessionBatch.id, sinkBatch.id, echoBatch.id])
    for (const batch of batches) {
      expect(Schema.is(ReviewBatch)(batch)).toBe(true)
      expect(batch.estimatedChars).toBeLessThanOrEqual(900)
    }

    // External callers and symbols are routed strictly to the batch containing their defining hunk
    expect(authBatch.symbols).toEqual(["verifyToken"])
    expect([...authBatch.externalCallerIds].sort()).toEqual(["E1", "E2"])

    expect(sessionBatch.symbols).toEqual(["createSession"])
    expect(sessionBatch.externalCallerIds).toEqual(["E3"])

    expect(sinkBatch.symbols).toEqual([])
    expect(sinkBatch.externalCallerIds).toEqual([])

    expect(echoBatch.symbols).toEqual([])
    expect(echoBatch.externalCallerIds).toEqual([])

    // 100% hunk coverage invariant
    expect(batches.flatMap((b) => b.hunkIds).sort()).toEqual(Object.keys(graph.hunks).sort())
  })

  test("computeBatchTargetChars clamps by contextTokens and packReviewBatches falls back to it when targetChars is omitted", () => {
    expect(computeBatchTargetChars(undefined)).toBe(12_000)
    expect(computeBatchTargetChars(0)).toBe(12_000)
    expect(computeBatchTargetChars(-1_000)).toBe(12_000)
    expect(computeBatchTargetChars(16_000)).toBe(4_000)
    expect(computeBatchTargetChars(32_000)).toBe(6_400)
    expect(computeBatchTargetChars(64_000)).toBe(12_000)
    expect(computeBatchTargetChars(200_000)).toBe(12_000)

    // Two unrelated ~3_000-char files: fit together under 12_000 (200k tokens), split under 4_000 (16k tokens).
    const twoMediumFiles = Array.from({ length: 2 }, (_, file) => {
      const lines = Array.from({ length: 10 + file }, (_, line) => `+const m${file}_${line} = "${"z".repeat(260)}"`)
      return makePatch(`src/med${file}/mod.ts`, [`@@ -0,0 +1,${lines.length} @@`, ...lines].join("\n"))
    })
    const graph = buildDeterministicGraph({ patches: twoMediumFiles })

    expect(packReviewBatches(graph, { contextTokens: 200_000 })).toHaveLength(1)
    expect(packReviewBatches(graph, { contextTokens: 16_000 })).toHaveLength(2)
    // Explicit targetChars takes precedence over contextTokens.
    expect(packReviewBatches(graph, { targetChars: 12_000, contextTokens: 16_000 })).toHaveLength(1)
  })

  test("formatExpandableGraphSummary renders per-batch <details><summary> with hunks, deletion ranges, provenance, cross-batch edges, and caller capping", () => {
    const dir = "/repo"
    const patches: FileDiff.Info[] = [
      makePatch(
        "src/auth.ts",
        [
          "@@ -1,2 +1,3 @@",
          "-export function verifyToken(raw: string) {",
          "+export function verifyToken(raw: string, strict: boolean) {",
          `+  ${pad("authHead", 260)}`,
          "   return raw.length > 0",
          "@@ -20,1 +21,2 @@",
          "-  return raw.trim().length > 0",
          `+  ${pad("authTail", 260)}`,
          "+  return strict ? raw.trim().length > 8 : raw.trim().length > 0",
        ].join("\n"),
      ),
      makePatch(
        "src/session.ts",
        [
          "@@ -1,1 +1,4 @@",
          "-export function createSession(tok: string) {",
          "+export function createSession(tok: string, strict: boolean) {",
          `+  ${pad("sessionA", 260)}`,
          `+  ${pad("sessionB", 260)}`,
          "+  return verifyToken(tok, strict)",
        ].join("\n"),
      ),
      makePatch(
        "src/legacy.ts",
        "@@ -1,3 +0,0 @@\n-export function legacyAuth() {\n-  return false\n-}",
        { status: "deleted" },
      ),
      makePatch("src/e1.ts", "@@ -3,1 +3,1 @@\n-const result = verifyToken(request.token)\n+const result = verifyToken(request.token, true)"),
      makePatch("src/e2.ts", "@@ -4,1 +4,1 @@\n-const output = verifyToken(context.token)\n+const output = verifyToken(context.token, true)"),
      makePatch("src/e3.ts", "@@ -5,1 +5,1 @@\n-const answer = verifyToken(payload.token)\n+const answer = verifyToken(payload.token, true)"),
    ]

    const messages = [
      { id: "msg_1", type: "user", text: "Require strict flag in verifyToken" },
      {
        id: "msg_2",
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_1",
            name: "edit",
            state: {
              status: "completed",
              input: {
                path: "/repo/src/auth.ts",
                oldString: "export function verifyToken(raw: string) {",
                newString: `export function verifyToken(raw: string, strict: boolean) {\n  ${pad("authHead", 260)}`,
              },
              content: [{ type: "text", text: "ok" }],
            },
          },
        ],
      },
    ] as unknown as SessionMessage.Info[]

    const externalCallers = Array.from({ length: 12 }, (_, idx) => ({
      id: `E${idx + 1}`,
      file: `src/caller-${idx + 1}.ts`,
      line: 10 + idx,
      symbol: "verifyToken",
      snippet: `verifyToken(tok_${idx + 1})`,
    }))

    const graph = buildDeterministicGraph({
      patches,
      directory: dir,
      messages,
      fileSymbols: {
        "src/auth.ts": {
          definitions: [{ name: "verifyToken", startLine: 1, endLine: 30, nameLine: 1, exported: true }],
          references: [],
        },
        "src/session.ts": {
          definitions: [{ name: "createSession", startLine: 1, endLine: 10, nameLine: 1, exported: true }],
          references: [{ name: "verifyToken", line: 4 }],
        },
      },
      externalCallers,
    })

    const batches = packReviewBatches(graph, { targetChars: 900 })
    const summary = formatExpandableGraphSummary(graph, batches)

    // Pure & deterministic, empty batch list produces empty string
    expect(formatExpandableGraphSummary(graph, batches)).toBe(summary)
    expect(formatExpandableGraphSummary(graph, [])).toBe("")

    // One <details><summary> block per batch
    const blocks = summary.match(/<details>[\s\S]*?<\/details>/g) ?? []
    expect(blocks).toHaveLength(batches.length)

    // B1 (auth.ts): concise summary line, [P1] provenance tag, same-function + cross-batch def-use edges, capped external callers
    const authBatch = batches.find((b) => b.files.includes("src/auth.ts"))!
    const authBlock = blocks[batches.indexOf(authBatch)]!
    expect(authBlock).toContain(`<summary>${authBatch.id} · 1 file · 2 hunks · 12 external callers</summary>`)
    expect(authBlock).toContain("- H1 src/auth.ts:1-3 (verifyToken) [P1]")
    expect(authBlock).toContain("- H2 src/auth.ts:21-22 (verifyToken) [P1]")
    expect(authBlock).toContain("- H1 --same-function:verifyToken--> H2")
    const sessionBatch = batches.find((b) => b.files.includes("src/session.ts"))!
    expect(authBlock).toContain(`- H1 --def-use:verifyToken--> H3 (${sessionBatch.id}:src/session.ts)`)
    // Capped at 10 external callers with +2 more suffix
    expect(authBlock).toContain("- src/caller-1.ts:10 [verifyToken]")
    expect(authBlock).toContain("- src/caller-10.ts:19 [verifyToken]")
    expect(authBlock).not.toContain("src/caller-11.ts")
    expect(authBlock).not.toContain("src/caller-12.ts")
    expect(authBlock).toContain("- +2 more")

    // Session batch shows [manual] provenance and reciprocal cross-batch edge pointing back to B1:src/auth.ts
    const sessionBlock = blocks[batches.indexOf(sessionBatch)]!
    expect(sessionBlock).toContain("- H3 src/session.ts:1-4 (createSession) [manual]")
    expect(sessionBlock).toContain(`- H1 (${authBatch.id}:src/auth.ts) --def-use:verifyToken--> H3`)

    // Deletion-only hunk renders its old deleted line range
    const legacyBatch = batches.find((b) => b.files.includes("src/legacy.ts"))!
    const legacyBlock = blocks[batches.indexOf(legacyBatch)]!
    expect(legacyBlock).toContain("- H4 src/legacy.ts:1 (deletes old lines 1-3) [manual]")

    // Pure-echo batch carries [PURE-ECHO] in <summary> and [echo x3] on hunks
    const echoBatch = batches.find((b) => b.isPureEcho)!
    const echoBlock = blocks[batches.indexOf(echoBatch)]!
    expect(echoBlock).toContain(`<summary>${echoBatch.id} · 3 files · 3 hunks · 0 external callers [PURE-ECHO]</summary>`)
    expect(echoBlock).toContain("- H5 src/e1.ts:3-3 [manual] [echo x3]")
    expect(echoBlock).toContain("- H6 src/e2.ts:4-4 [manual] [echo x3]")
    expect(echoBlock).toContain("- H7 src/e3.ts:5-5 [manual] [echo x3]")

    // Rename causal edges render across batches
    const renameGraph = buildDeterministicGraph({
      patches: [
        makePatch(
          "src/newAuth.ts",
          ["@@ -1,2 +1,4 @@", "-// oldAuth", "+// newAuth", `+${pad("renA", 260)}`, `+${pad("renB", 260)}`, " export const ok = true"].join(
            "\n",
          ),
          { oldFile: "src/oldAuth.ts" },
        ),
        makePatch("src/importer.ts", '@@ -1,1 +1,1 @@\n-import { ok } from "./oldAuth"\n+import { ok } from "./newAuth"'),
      ],
    })
    const renameBatches = packReviewBatches(renameGraph, { targetChars: 600 })
    const renameSummary = formatExpandableGraphSummary(renameGraph, renameBatches)
    expect(renameSummary).toContain("- H1 --rename:oldAuth--> H2 (B2:src/importer.ts)")
    expect(renameSummary).toContain("- H1 (B1:src/newAuth.ts) --rename:oldAuth--> H2")
  })

  test("deriveSessionProvenance skips expanded <review-scope> prompts and attributes post-review fixes to the originating human prompt", () => {
    const dir = "/repo"
    const patches: FileDiff.Info[] = [
      makePatch("src/auth.ts", "@@ -1,3 +1,4 @@\n export function verify(tok: string) {\n+  if (tok.trim().length < 16) return false\n   return true\n }"),
    ]
    const messages = [
      { id: "msg_1", type: "user", text: "Add token validation in verify" },
      {
        id: "msg_2",
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_1",
            name: "edit",
            state: {
              status: "completed",
              input: { path: "/repo/src/auth.ts", oldString: "return true", newString: "if (tok.length < 16) return false\n  return true" },
              content: [{ type: "text", text: "ok" }],
            },
          },
        ],
      },
      // Injected expanded /review prompt (starts with role prose, carries <review-scope>) followed by post-review fix edit
      { id: "msg_3", type: "user", text: "You are Kilo Code, finalizing a code review.\n<review-scope>\ntarget: uncommitted\n</review-scope>" },
      {
        id: "msg_4",
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_2",
            name: "edit",
            state: {
              status: "completed",
              input: {
                path: "/repo/src/auth.ts",
                oldString: "if (tok.length < 16) return false",
                newString: "if (tok.trim().length < 16) return false",
              },
              content: [{ type: "text", text: "ok" }],
            },
          },
        ],
      },
    ] as unknown as SessionMessage.Info[]

    const graph = buildDeterministicGraph({ patches, messages, directory: dir })
    const authHunk = Object.values(graph.hunks)[0]!
    expect(authHunk.provenance).toMatchObject({
      kind: "session",
      promptIndex: 1,
      promptId: "msg_1",
      promptSummary: "Add token validation in verify",
    })
    const rendered = formatGraphForReview(graph, packReviewBatches(graph))
    expect(rendered).toContain('P1: "Add token validation in verify"')
    expect(rendered).not.toContain("review-scope")
    expect(rendered).not.toContain("P2:")
  })

  test("deriveSessionProvenance does not let patch context lines claim authorship from an earlier prompt", () => {
    const dir = "/repo"
    const patches: FileDiff.Info[] = [
      // The whole function is added relative to HEAD, but only its return line changed after the first prompt.
      makePatch(
        "src/auth.ts",
        "@@ -0,0 +1,4 @@\n+export function verify(tok: string) {\n+  if (tok.length < 16) return false\n+  return tok.length >= 16\n+}",
      ),
    ]
    const messages = [
      { id: "msg_1", type: "user", text: "Add verify" },
      {
        id: "msg_2",
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_1",
            name: "write",
            state: {
              status: "completed",
              input: {
                path: "/repo/src/auth.ts",
                content: "export function verify(tok: string) {\n  if (tok.length < 16) return false\n  return true\n}\n",
              },
              content: [{ type: "text", text: "ok" }],
            },
          },
        ],
      },
      { id: "msg_3", type: "user", text: "Return the length comparison" },
      {
        id: "msg_4",
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_2",
            name: "patch",
            state: {
              status: "completed",
              input: {
                patchText:
                  "*** Begin Patch\n*** Update File: /repo/src/auth.ts\n@@\n export function verify(tok: string) {\n   if (tok.length < 16) return false\n-  return true\n+  return tok.length >= 16\n }\n*** End Patch",
              },
              content: [{ type: "text", text: "ok" }],
            },
          },
        ],
      },
    ] as unknown as SessionMessage.Info[]

    const graph = buildDeterministicGraph({ patches, messages, directory: dir })
    const hunk = Object.values(graph.hunks)[0]!
    // The later patch only added the comparison line; its context lines must not outvote the prompt that wrote the rest.
    expect(hunk.provenance).toMatchObject({ kind: "session", promptIndex: 1, promptId: "msg_1", tool: "write" })
  })

  test("pure-deletion hunks in surviving files use new-file gap coordinates instead of shifted oldStart..oldEnd", () => {
    const patches: FileDiff.Info[] = [
      // Pure deletion inside `keepInside` (lines 1-6) after earlier deletions shifted oldStart to 40
      makePatch("src/shifted.ts", "@@ -40,2 +3,0 @@\n-  const stale = oldHelper()\n-  if (stale) return false"),
      // Pure deletion of `removedFn` right after `keepInside` (ends at line 6), with oldStart shifted into `unrelatedTail` (lines 20-30)
      makePatch("src/shifted.ts", "@@ -22,3 +6,0 @@\n-export function removedFn() {\n-  return 1\n-}"),
    ]

    const graph = buildDeterministicGraph({
      patches,
      fileSymbols: {
        "src/shifted.ts": {
          definitions: [
            { name: "keepInside", startLine: 1, endLine: 6, nameLine: 1, exported: true },
            { name: "unrelatedTail", startLine: 20, endLine: 30, nameLine: 22, exported: true },
            { name: "farAway", startLine: 38, endLine: 45, nameLine: 40, exported: true },
          ],
          references: [
            { name: "tailRef", line: 23 },
            { name: "farRef", line: 41 },
          ],
        },
      },
    })

    const hunks = Object.values(graph.hunks)
    // `parsePatch` normalizes `+k,0` pure-deletion headers to `newStart = k + 1`.
    const insideHunk = hunks.find((h) => h.newStart === 4)!
    const adjacentHunk = hunks.find((h) => h.newStart === 7)!

    expect(insideHunk.enclosingSymbol).toBe("keepInside")
    expect(insideHunk.symbolsDefined).toEqual(["keepInside"])
    expect(insideHunk.exportedSymbols).toEqual(["keepInside"])
    expect(insideHunk.symbolsReferenced).not.toContain("farRef")

    // Deleting right after `keepInside` (line 6) must not attribute `keepInside` OR `unrelatedTail` at oldStart=22
    expect(adjacentHunk.enclosingSymbol).toBeUndefined()
    expect(adjacentHunk.symbolsDefined).not.toContain("unrelatedTail")
    expect(adjacentHunk.symbolsDefined).not.toContain("keepInside")
    expect(adjacentHunk.exportedSymbols).not.toContain("unrelatedTail")
    expect(adjacentHunk.symbolsReferenced).not.toContain("tailRef")
  })

  test("linear quote scanner handles escaped, mixed, unclosed, and pathological quote-heavy lines without backtracking", () => {
    const preserve = new Set(["fetchUser"])

    expect(normalizeLineForShape('fetchUser("a \\"b\\" c", \'x \\\'y\\\'\', `tpl \\`z\\``)', preserve)).toBe(
      'fetchUser("S", "S", "S")',
    )
    // Unclosed double quote stays verbatim while a subsequent closed single-quoted string is still normalized.
    expect(normalizeLineForShape(`fetchUser("unclosed 'closed'`, preserve)).toBe(`fetchUser("I "S"`)

    // Lexical fallback in buildDeterministicGraph strips string contents so identifiers inside strings aren't referenced.
    const graph = buildDeterministicGraph({
      patches: [
        makePatch("notes/config.txt", `@@ -1,1 +1,1 @@\n-old\n+const msg = "secretToken" + realIdentifier + 'otherToken'`),
      ],
    })
    const hunk = Object.values(graph.hunks)[0]!
    expect(hunk.symbolsReferenced).toContain("realIdentifier")
    expect(hunk.symbolsReferenced).not.toContain("secretToken")
    expect(hunk.symbolsReferenced).not.toContain("otherToken")

    // Pathological closed and unclosed escaped-quote lines must not backtrack. The test's default timeout guards
    // super-linear behavior without a wall-clock assertion that flakes on loaded runners.
    const pathologicalClosed = `fetchUser("${'\\"'.repeat(20_000)}")`
    expect(normalizeLineForShape(pathologicalClosed, preserve)).toBe('fetchUser("S")')

    const pathologicalUnclosed = `fetchUser("${'\\"'.repeat(20_000)}`
    expect(normalizeLineForShape(pathologicalUnclosed, preserve)).toContain("fetchUser")
  })

  test("addDefUseEdges preserves full bipartite edges below cap and bounds fan-out linearly above MAX_DEF_USE_EDGES_PER_SYMBOL", () => {
    // Below cap: 4 defs x 4 refs = 16 <= MAX_DEF_USE_EDGES_PER_SYMBOL -> full bipartite product
    const smallPatches: FileDiff.Info[] = []
    const smallSymbols: Record<
      string,
      {
        definitions: { name: string; startLine: number; endLine: number; nameLine: number; exported?: boolean }[]
        references: { name: string; line: number }[]
      }
    > = {}
    for (let i = 0; i < 4; i++) {
      const defFile = `src/def-${i}.ts`
      const refFile = `src/ref-${i}.ts`
      smallPatches.push(makePatch(defFile, `@@ -1,1 +1,1 @@\n-export function shared() {}\n+export function shared() { return ${i} }`))
      smallPatches.push(makePatch(refFile, `@@ -1,1 +1,1 @@\n-shared()\n+shared(${i})`))
      smallSymbols[defFile] = {
        definitions: [{ name: "shared", startLine: 1, endLine: 1, nameLine: 1, exported: true }],
        references: [],
      }
      smallSymbols[refFile] = {
        definitions: [],
        references: [{ name: "shared", line: 1 }],
      }
    }
    const smallGraph = buildDeterministicGraph({ patches: smallPatches, fileSymbols: smallSymbols })
    const smallDefUse = smallGraph.edges.filter((e) => e.kind === "def-use" && e.symbol === "shared")
    expect(smallDefUse).toHaveLength(16)

    // Above cap: 20 defs x 20 refs = 400 > MAX_DEF_USE_EDGES_PER_SYMBOL -> linear O(D + R) bound
    const defCount = 20
    const refCount = 20
    expect(defCount * refCount).toBeGreaterThan(MAX_DEF_USE_EDGES_PER_SYMBOL)
    const largePatches: FileDiff.Info[] = []
    const largeSymbols: typeof smallSymbols = {}
    for (let i = 0; i < defCount; i++) {
      const file = `src/mod-${i}.ts`
      // Place one def hunk and one ref hunk in the same file for i < 5 to verify same-file preference.
      if (i < 5) {
        largePatches.push(
          makePatch(
            file,
            `@@ -1,1 +1,1 @@\n-export function common() {}\n+export function common() { return ${i} }\n@@ -10,1 +10,1 @@\n-common()\n+common(${i})`,
          ),
        )
        largeSymbols[file] = {
          definitions: [{ name: "common", startLine: 1, endLine: 1, nameLine: 1, exported: true }],
          references: [{ name: "common", line: 10 }],
        }
        continue
      }
      largePatches.push(makePatch(file, `@@ -1,1 +1,1 @@\n-export function common() {}\n+export function common() { return ${i} }`))
      largeSymbols[file] = {
        definitions: [{ name: "common", startLine: 1, endLine: 1, nameLine: 1, exported: true }],
        references: [],
      }
    }
    for (let i = 5; i < refCount; i++) {
      const file = `src/caller-${i}.ts`
      largePatches.push(makePatch(file, `@@ -1,1 +1,1 @@\n-common()\n+common(${i})`))
      largeSymbols[file] = {
        definitions: [],
        references: [{ name: "common", line: 1 }],
      }
    }

    const largeGraph = buildDeterministicGraph({ patches: largePatches, fileSymbols: largeSymbols })
    const largeDefUse = largeGraph.edges.filter((e) => e.kind === "def-use" && e.symbol === "common")

    // Strictly bounded by O(D + R), far below D * R = 400.
    expect(largeDefUse.length).toBeLessThanOrEqual(defCount + refCount)
    expect(largeDefUse.length).toBeGreaterThanOrEqual(Math.max(defCount, refCount))

    // Connected component invariant: all 40 hunks still belong to one component.
    expect(largeGraph.components).toHaveLength(1)
    expect(largeGraph.components[0]!.hunkIds).toHaveLength(defCount + refCount)

    // Foundation invariant: every definition hunk still has at least one outgoing def-use edge.
    const defHunkIds = Object.values(largeGraph.hunks)
      .filter((h) => h.symbolsDefined.includes("common"))
      .map((h) => h.id)
    for (const defId of defHunkIds) {
      expect(largeDefUse.some((e) => e.fromId === defId)).toBe(true)
    }

    // Same-file preference: ref hunks in mod-0..mod-4 link from their same-file def hunk.
    for (let i = 0; i < 5; i++) {
      const file = `src/mod-${i}.ts`
      const defHunk = Object.values(largeGraph.hunks).find((h) => h.file === file && h.symbolsDefined.includes("common"))!
      const refHunk = Object.values(largeGraph.hunks).find((h) => h.file === file && h.symbolsReferenced.includes("common"))!
      expect(largeDefUse.some((e) => e.fromId === defHunk.id && e.toId === refHunk.id)).toBe(true)
    }
  })

  test("packReviewBatches caps non-echo batches at MAX_FILES_PER_BATCH while keeping pure-echo batching intact", () => {
    // 7 unrelated small non-echo files (distinct shapes so they are not collapsed as echoes, total well under 12k
    // targetChars) -> split into [3, 3, 1] batches.
    const distinctBodies = [
      "@@ -1,1 +1,2 @@\n-export const a = 1\n+export const a = 2\n+export function fnA() { return a }",
      "@@ -1,1 +1,2 @@\n-export let b = 'x'\n+export let b = 'y'\n+if (!b) throw new Error('empty')",
      "@@ -1,1 +1,3 @@\n-export const c = []\n+export const c = [1, 2]\n+export const sumC = c.reduce((acc, n) => acc + n, 0)\n+export const hasC = sumC > 0",
      "@@ -1,1 +1,2 @@\n-export class Box {}\n+export class Box { readonly id = 1\n+  read() { return this.id } }",
      "@@ -1,1 +1,2 @@\n-export type Mode = 'a'\n+export type Mode = 'a' | 'b'\n+export const DEFAULT_MODE: Mode = 'b'",
      "@@ -1,1 +1,2 @@\n-export function f(x: number) { return x }\n+export function f(x: number, y: number) { return x * y }\n+export const fZero = f(0, 1)",
      "@@ -1,1 +1,2 @@\n-export const map = new Map()\n+export const map = new Map([['k', 1]])\n+export const hasK = map.has('k')",
    ]
    const unrelatedPatches: FileDiff.Info[] = distinctBodies.map((body, idx) => makePatch(`src/mod-${idx}.ts`, body))
    const unrelatedGraph = buildDeterministicGraph({ patches: unrelatedPatches })
    const unrelatedBatches = packReviewBatches(unrelatedGraph)
    expect(unrelatedBatches).toHaveLength(3)
    expect(unrelatedBatches.map((b) => b.files.length)).toEqual([MAX_FILES_PER_BATCH, MAX_FILES_PER_BATCH, 1])
    expect(unrelatedBatches.every((b) => !b.isPureEcho)).toBe(true)
    expect(unrelatedBatches.flatMap((b) => b.hunkIds).sort()).toEqual(Object.keys(unrelatedGraph.hunks).sort())

    // Single connected non-echo component spanning 6 files (1 foundation + 5 distinct non-echo callers, small total chars)
    // must peel & split so no non-echo batch exceeds MAX_FILES_PER_BATCH.
    const consumerBodies = [
      "@@ -1,1 +1,2 @@\n-coreOp()\n+coreOp(true)\n+export const tag = 'first'",
      "@@ -1,1 +1,3 @@\n-coreOp()\n+if (ready) {\n+  coreOp(false)\n+}",
      "@@ -1,1 +1,1 @@\n-coreOp()\n+export function runConsumer() { return coreOp(true) }",
      "@@ -1,1 +1,2 @@\n-coreOp()\n+const list = [coreOp(false), 1]\n+export const count = list.length",
      "@@ -1,1 +1,1 @@\n-coreOp()\n+try { coreOp(true) } catch (err) { throw err }",
    ]
    const connectedPatches: FileDiff.Info[] = [
      makePatch("src/core.ts", "@@ -1,1 +1,1 @@\n-export function coreOp() {}\n+export function coreOp(flag: boolean) {}"),
      ...consumerBodies.map((body, idx) => makePatch(`src/consumer-${idx}.ts`, body)),
    ]
    const connectedGraph = buildDeterministicGraph({
      patches: connectedPatches,
      fileSymbols: {
        "src/core.ts": {
          definitions: [{ name: "coreOp", startLine: 1, endLine: 1, nameLine: 1, exported: true }],
          references: [],
        },
        ...Object.fromEntries(
          Array.from({ length: 5 }, (_, idx) => [
            `src/consumer-${idx}.ts`,
            { definitions: [], references: [{ name: "coreOp", line: idx === 1 ? 2 : 1 }] },
          ]),
        ),
      },
    })
    expect(connectedGraph.components).toHaveLength(1)
    const connectedBatches = packReviewBatches(connectedGraph)
    expect(connectedBatches.every((b) => !b.isPureEcho && b.files.length <= MAX_FILES_PER_BATCH)).toBe(true)
    expect(connectedBatches[0]!.files).toEqual(["src/core.ts"])
    expect(connectedBatches.slice(1).map((b) => b.files.length)).toEqual([MAX_FILES_PER_BATCH, 2])
    expect(connectedBatches.flatMap((b) => b.hunkIds).sort()).toEqual(Object.keys(connectedGraph.hunks).sort())

    // 6 pure-echo files well under targetChars stay together in ONE pure-echo batch (file cap does not split pure-echo).
    const pureEchoPatches: FileDiff.Info[] = Array.from({ length: 6 }, (_, idx) =>
      makePatch(
        `src/echo-${idx}.ts`,
        `@@ -2,1 +2,1 @@\n-const res${idx} = legacyCall(item${idx}.tok)\n+const res${idx} = modernCall(item${idx}.tok, true)`,
      ),
    )
    const pureEchoGraph = buildDeterministicGraph({ patches: pureEchoPatches })
    const pureEchoBatches = packReviewBatches(pureEchoGraph)
    expect(pureEchoBatches).toHaveLength(1)
    expect(pureEchoBatches[0]!.isPureEcho).toBe(true)
    expect(pureEchoBatches[0]!.files).toHaveLength(6)
  })

  test("loadCachedLanguageParsers reuses WASM parser and query instances across review runs", async () => {
    const first = await loadCachedLanguageParsers(["src/a.ts"])
    const second = await loadCachedLanguageParsers(["src/b.ts"])
    expect(first?.ts).toBeDefined()
    expect(second?.ts).toBe(first?.ts)
    expect(second?.ts?.parser).toBe(first?.ts?.parser)
    expect(second?.ts?.query).toBe(first?.ts?.query)
  })
})

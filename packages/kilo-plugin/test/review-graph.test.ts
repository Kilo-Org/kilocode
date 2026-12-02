import type { FileDiff } from "@opencode/schema/file-diff"
import { loadRequiredLanguageParsers } from "@kilocode/kilo-indexing/tree-sitter"
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { buildChangeGraph, buildDeterministicGraph, normalizeLineForShape } from "../src/review/graph"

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

      const graph = await Effect.runPromise(buildChangeGraph({ patches, directory: dir }))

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
      await rm(dir, { recursive: true, force: true })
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

      const graph = await Effect.runPromise(buildChangeGraph({ patches, directory: dir }))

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
      await rm(dir, { recursive: true, force: true })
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
})

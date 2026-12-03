import type { Bus } from "@opencode/core/bus"
import { Model } from "@opencode/core/model"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { FileDiff } from "@opencode/schema/file-diff"
import { Provider } from "@opencode/schema/provider"
import { SessionID } from "@opencode/schema/session-id"
import type { SessionMessage } from "@opencode/schema/session-message"
import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Queue, type Schema, Stream } from "effect"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  createAutoReviewTracker,
  generateAutoReviewPrompt,
  parseAutoReviewArgs,
  readAutoReviewEnabled,
  registerAutoReview,
  writeAutoReviewEnabled,
} from "../src/review/autoreview"
import type { Env } from "../src/review/env"
import { buildDeterministicGraph } from "../src/review/graph"
import { extractCurrentTurnTouchedFiles } from "../src/review/graph-provenance"
import { resolveReviewModel } from "../src/review/graph-runner"
import { createReviewStore, makeReviewTools } from "../src/review/graph-tools"
import type { Scope } from "../src/review/scope"
import { parseModelFlag, readReviewSettings, writeReviewSettings } from "../src/review/settings"

function memoryStorage(): Context["storage"] {
  const map = new Map<string, Schema.Json>()
  return {
    get: (key) => Effect.sync(() => map.get(key)),
    set: (key, value) =>
      Effect.sync(() => {
        map.set(key, value)
      }),
    remove: (key) =>
      Effect.sync(() => {
        map.delete(key)
      }),
    scan: () => Effect.succeed({ entries: [], truncated: false }),
  }
}

describe("review /autoreview (Track 2 opt-in agent-in-the-loop)", () => {
  test("parseAutoReviewArgs parses --enable, --disable, --status, --help, and unknown options", () => {
    expect(parseAutoReviewArgs("--enable")).toEqual({ kind: "enable" })
    expect(parseAutoReviewArgs("--disable")).toEqual({ kind: "disable" })
    expect(parseAutoReviewArgs("--status")).toEqual({ kind: "status" })
    expect(parseAutoReviewArgs("")).toEqual({ kind: "status" })
    expect(parseAutoReviewArgs("--help")).toEqual({ kind: "help" })
    expect(parseAutoReviewArgs("--bogus")).toEqual({ kind: "help", error: "Unknown /autoreview option: --bogus" })
  })

  test("readAutoReviewEnabled / writeAutoReviewEnabled persists opt-in flag in ctx.storage", async () => {
    const storage = memoryStorage()
    expect(await Effect.runPromise(readAutoReviewEnabled(storage))).toBe(false)
    await Effect.runPromise(writeAutoReviewEnabled(storage, true))
    expect(await Effect.runPromise(readAutoReviewEnabled(storage))).toBe(true)
    await Effect.runPromise(writeAutoReviewEnabled(storage, false))
    expect(await Effect.runPromise(readAutoReviewEnabled(storage))).toBe(false)
  })

  test("createAutoReviewTracker skips unchanged diffs, caps at 2 cycles, and resets on new human prompt", () => {
    const tracker = createAutoReviewTracker(2)
    const sid = "ses_1"

    // Turn 1 with hash_a runs cycle 1
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_a", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "run",
      cycle: 1,
    })
    tracker.beginCycle(sid, "hash_a")
    // In-flight skips overlapping triggers
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_b", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "skip",
      reason: "in-flight",
    })
    tracker.finishCycle(sid)

    // Unchanged hash after review (no edits made -> APPROVE) skips cleanly (no infinite loop!)
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_a", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "skip",
      reason: "unchanged",
    })

    // Agent fixed findings -> new hash_b runs cycle 2
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_b", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "run",
      cycle: 2,
    })
    tracker.beginCycle(sid, "hash_b")
    tracker.finishCycle(sid)

    // Third change within same user turn hits the hard cap (2/2)
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_c", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "limit-reached",
      cycles: 2,
    })

    // Fresh human prompt resets the cycle budget back to cycle 1
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_c", latestUserPromptId: "msg_u2" })).toEqual({
      kind: "run",
      cycle: 1,
    })

    // Stopping/aborting Cycle 1 prevents Cycle 2 from starting on the same turn, until a new human prompt arrives
    tracker.beginCycle(sid, "hash_c")
    tracker.abortTurn(sid)
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_d", latestUserPromptId: "msg_u2" })).toEqual({
      kind: "skip",
      reason: "aborted",
    })
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_d", latestUserPromptId: "msg_u3" })).toEqual({
      kind: "run",
      cycle: 1,
    })
  })

  test("generateAutoReviewPrompt embeds ChangeGraph, reviewId, structured tools, and autonomous CRITICAL/WARNING fix directive", () => {
    const patches: FileDiff.Info[] = [
      {
        file: "src/auth.ts",
        patch: "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = true\n",
        additions: 1,
        deletions: 1,
        status: "modified",
      },
    ]
    const graph = buildDeterministicGraph({ patches })
    const scope: Scope = {
      target: "uncommitted",
      files: [{ file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" }],
      size: { lines: 120, files: 1, tier: "medium" },
      patches,
    }

    const prompt = generateAutoReviewPrompt({ scope, graph, reviewId: "rev_abc123", cycle: 1 })
    expect(prompt).toContain("AUTONOMOUS AUTO-REVIEW CYCLE 1/2")
    expect(prompt).toContain("Do NOT call the question tool.")
    expect(prompt).toContain("CRITICAL** and **WARNING")
    expect(prompt).toContain("reviewId=rev_abc123")
    expect(prompt).toContain("review_submit_batch")
    expect(prompt).toContain("review_get_results")
    // Autonomous mode must not embed contradictory human-review no-edit / question directives.
    expect(prompt).not.toContain("<user-guidance>")
    expect(prompt).not.toContain("Example question tool call")
    expect(prompt).not.toContain("not permission to edit")
  })

  test("registerAutoReview triggers on session.execution.succeeded after /autoreview --enable, skips child/foreign sessions and unchanged diffs", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-autoreview-test-"))
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" })
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(path.join(dir, "src", "auth.ts"), "export const strict = true\n")

      const storage = memoryStorage()
      const events = await Effect.runPromise(Queue.unbounded<{ type: string; data: Record<string, unknown> }>())
      const commands = new Map<
        string,
        { execute: (input: { sessionID: SessionID; prompt: { text: string }; delivery: "queue" }) => Effect.Effect<void, unknown> }
      >()
      const syntheticCalls: { sessionID: string; text: string; description?: string; delivery?: string }[] = []
      const barriers = new Map<string, Deferred.Deferred<void>>()
      let toolReloads = 0

      const rootSessionID = SessionID.make("ses_root_autoreview")
      const childSessionID = SessionID.make("ses_child_autoreview")
      const foreignSessionID = SessionID.make("ses_foreign_autoreview")
      const patches: FileDiff.Info[] = [
        {
          file: "src/auth.ts",
          patch: "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = true\n",
          additions: 1,
          deletions: 1,
          status: "modified",
        },
        // Stale uncommitted change from earlier in the day — NOT touched during this turn!
        {
          file: "src/stale-morning.ts",
          patch: "--- a/src/stale-morning.ts\n+++ b/src/stale-morning.ts\n@@ -1,1 +1,1 @@\n-export const oldVal = 1\n+export const oldVal = 2\n",
          additions: 1,
          deletions: 1,
          status: "modified",
        },
      ]

      const ctx = {
        storage,
        command: {
          transform: (
            cb: (editor: {
              add: (def: {
                name: string
                execute: (input: { sessionID: SessionID; prompt: { text: string }; delivery: "queue" }) => Effect.Effect<void, unknown>
              }) => void
            }) => void,
          ) =>
            Effect.sync(() => {
              cb({ add: (def) => commands.set(def.name, def) })
            }),
        },
        tool: {
          reload: () =>
            Effect.sync(() => {
              toolReloads += 1
            }),
        },
        event: {
          subscribe: (filter?: { readonly types?: readonly string[] }) =>
            Stream.fromQueue(events).pipe(
              Stream.filter((e) => !filter?.types || filter.types.includes(e.type)),
            ),
        },
        session: {
          get: (input: { sessionID: SessionID }) => {
            const barrier = barriers.get(input.sessionID)
            if (barrier) {
              barriers.delete(input.sessionID)
              return Deferred.succeed(barrier, undefined).pipe(Effect.as(undefined))
            }
            if (input.sessionID === childSessionID) {
              return Effect.succeed({ id: childSessionID, parentID: rootSessionID, location: { directory: dir } })
            }
            if (input.sessionID === foreignSessionID) {
              return Effect.succeed({ id: foreignSessionID, location: { directory: "/other/worktree" } })
            }
            return Effect.succeed({ id: rootSessionID, location: { directory: dir } })
          },
          context: () =>
            Effect.succeed([
              { id: "msg_u1", type: "user", text: "Enable strict auth" },
              {
                id: "msg_a1",
                type: "assistant",
                content: [
                  {
                    type: "tool",
                    id: "call_1",
                    name: "edit",
                    state: {
                      status: "completed",
                      input: {
                        path: path.join(dir, "src", "auth.ts"),
                        oldString: "export const strict = false",
                        newString: "export const strict = true",
                      },
                      content: [{ type: "text", text: "ok" }],
                    },
                  },
                ],
              },
            ]),
          synthetic: (input: { sessionID: string; text: string; description?: string; delivery?: string }) =>
            Effect.sync(() => {
              syntheticCalls.push(input)
            }),
          prompt: () => Effect.void,
        },
      } as unknown as Context

      const bus = {
        publish: () => Effect.void,
      } as unknown as Bus.Interface

      const env = {
        location: { directory: dir, project: { directory: dir } },
        directory: dir,
        vcs: {
          get: () => Effect.succeed({ data: { provider: "git", branch: { current: "feature", default: "v2" } } }),
          status: () =>
            Effect.succeed({
              data: [
                { file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" as const },
                { file: "src/stale-morning.ts", additions: 1, deletions: 1, status: "modified" as const },
              ],
            }),
          diff: () => Effect.succeed({ data: patches }),
          base: () => Effect.succeed({ data: { ref: "origin/v2", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ data: ["v2", "feature"] }) },
        },
      } as unknown as Env

      const reviewStore = createReviewStore()
      let barrierSeq = 0
      const drainEvents = () =>
        Effect.gen(function* () {
          const barrierID = SessionID.make(`ses_barrier_${++barrierSeq}`)
          const done = yield* Deferred.make<void>()
          barriers.set(barrierID, done)
          yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: barrierID } })
          yield* Deferred.await(done)
        })

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* registerAutoReview({ ctx, bus, env, reviewStore })

            // 1. Enable via /autoreview --enable command
            const cmd = commands.get("autoreview")
            expect(cmd).toBeDefined()
            yield* cmd!.execute({ sessionID: rootSessionID, prompt: { text: "--enable" }, delivery: "queue" })

            // 2. Child sub-agent and foreign-location sessions must NOT trigger auto-review
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: childSessionID } })
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: foreignSessionID } })
            yield* drainEvents()
            expect(syntheticCalls).toHaveLength(0)

            // 3. Root session finishing with uncommitted changes MUST trigger Cycle 1/2
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* drainEvents()
            expect(syntheticCalls).toHaveLength(1)
            expect(syntheticCalls[0]!.sessionID).toBe(rootSessionID)
            expect(toolReloads).toBe(1)
            expect(reviewStore.hasRuns()).toBe(true)
            expect(syntheticCalls[0]!.description).toContain("Auto-review cycle 1/2")
            expect(syntheticCalls[0]!.text).toContain("AUTONOMOUS AUTO-REVIEW CYCLE 1/2")
            expect(syntheticCalls[0]!.text).toContain("<change-graph>")
            expect(syntheticCalls[0]!.text).toContain("src/auth.ts")
            expect(syntheticCalls[0]!.text).not.toContain("src/stale-morning.ts")

            // 4. Same root session finishing again with unchanged diff MUST NOT re-trigger
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* drainEvents()
            expect(syntheticCalls).toHaveLength(1)
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("registerAutoReview does NOT trigger when a manual /review turn applies fixes", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-autoreview-manual-review-"))
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" })
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(path.join(dir, "src", "auth.ts"), "export const strict = true\n")

      const storage = memoryStorage()
      const events = await Effect.runPromise(Queue.unbounded<{ type: string; data: Record<string, unknown> }>())
      const barriers = new Map<SessionID, Deferred.Deferred<void>>()
      const syntheticCalls: { sessionID: string; text: string }[] = []
      const rootSessionID = SessionID.make("ses_root_manual_review")
      const patches: FileDiff.Info[] = [
        {
          file: "src/auth.ts",
          patch: "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = true\n",
          additions: 1,
          deletions: 1,
          status: "modified",
        },
      ]

      await Effect.runPromise(writeAutoReviewEnabled(storage, true))

      const ctx = {
        storage,
        command: { transform: () => Effect.void },
        tool: { reload: () => Effect.void },
        event: {
          subscribe: (filter?: { readonly types?: readonly string[] }) =>
            Stream.fromQueue(events).pipe(Stream.filter((e) => !filter?.types || filter.types.includes(e.type))),
        },
        session: {
          get: (input: { sessionID: SessionID }) => {
            const barrier = barriers.get(input.sessionID)
            if (barrier) {
              barriers.delete(input.sessionID)
              return Deferred.succeed(barrier, undefined).pipe(Effect.as(undefined))
            }
            return Effect.succeed({ id: rootSessionID, location: { directory: dir } })
          },
          context: () =>
            Effect.succeed([
              { id: "msg_r1", type: "user", text: "You are Kilo Code...\n<review-scope>\ntarget: uncommitted\n</review-scope>" },
              {
                id: "msg_r2",
                type: "assistant",
                content: [
                  {
                    type: "tool",
                    id: "call_fix",
                    name: "edit",
                    state: {
                      status: "completed",
                      input: {
                        path: path.join(dir, "src", "auth.ts"),
                        oldString: "export const strict = false",
                        newString: "export const strict = true",
                      },
                      content: [{ type: "text", text: "ok" }],
                    },
                  },
                ],
              },
            ]),
          synthetic: (input: { sessionID: string; text: string }) =>
            Effect.sync(() => {
              syntheticCalls.push(input)
            }),
          prompt: () => Effect.void,
        },
      } as unknown as Context

      const bus = { publish: () => Effect.void } as unknown as Bus.Interface
      const env = {
        location: { directory: dir, project: { directory: dir } },
        directory: dir,
        vcs: {
          get: () => Effect.succeed({ data: { provider: "git", branch: { current: "feature", default: "v2" } } }),
          status: () =>
            Effect.succeed({ data: [{ file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" as const }] }),
          diff: () => Effect.succeed({ data: patches }),
          base: () => Effect.succeed({ data: { ref: "origin/v2", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ data: ["v2", "feature"] }) },
        },
      } as unknown as Env

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* registerAutoReview({ ctx, bus, env, reviewStore: createReviewStore() })
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            const barrierID = SessionID.make("ses_barrier_manual")
            const done = yield* Deferred.make<void>()
            barriers.set(barrierID, done)
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: barrierID } })
            yield* Deferred.await(done)
            expect(syntheticCalls).toHaveLength(0)
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("harness-driven fan-out spawns child sessions directly, skips top-level turn on clean APPROVE, and injects only CRITICAL/WARNING directives when blocking", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-autoreview-harness-"))
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" })
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(path.join(dir, "src", "auth.ts"), "export const strict = true\n")

      const storage = memoryStorage()
      await Effect.runPromise(writeAutoReviewEnabled(storage, true))
      const events = await Effect.runPromise(Queue.unbounded<{ type: string; data: Record<string, unknown> }>())
      const barriers = new Map<SessionID, Deferred.Deferred<void>>()
      const createdChildren: { id: SessionID; parentID?: SessionID; title?: string }[] = []
      const childPrompts: { sessionID: SessionID; text: string }[] = []
      const syntheticCalls: { sessionID: string; text: string; description?: string }[] = []
      const notices: string[] = []

      const rootSessionID = SessionID.make("ses_root_harness")
      const reviewStore = createReviewStore()
      const [, , submitBatch] = makeReviewTools(reviewStore)

      let mode: "clean" | "blocking" | "silent" | "low-confidence" = "clean"
      let patchVersion = 1
      let promptVersion = 1
      const currentPatches = (): FileDiff.Info[] => [
        {
          file: "src/auth.ts",
          patch: `--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = ${patchVersion === 1 ? "true" : `Boolean(${patchVersion})`}\n`,
          additions: 1,
          deletions: 1,
          status: "modified",
        },
      ]

      const ctx = {
        storage,
        command: { transform: () => Effect.void },
        tool: { reload: () => Effect.void },
        event: {
          subscribe: (filter?: { readonly types?: readonly string[] }) =>
            Stream.fromQueue(events).pipe(Stream.filter((e) => !filter?.types || filter.types.includes(e.type))),
        },
        session: {
          get: (input: { sessionID: SessionID }) => {
            const barrier = barriers.get(input.sessionID)
            if (barrier) {
              barriers.delete(input.sessionID)
              return Deferred.succeed(barrier, undefined).pipe(Effect.as(undefined))
            }
            return Effect.succeed({ id: rootSessionID, location: { directory: dir } })
          },
          create: (input?: { parentID?: SessionID; title?: string }) =>
            Effect.sync(() => {
              const id = SessionID.make(`ses_child_${createdChildren.length + 1}`)
              createdChildren.push({ id, parentID: input?.parentID, title: input?.title })
              return { id }
            }),
          prompt: (input: { sessionID: SessionID; text: string }) =>
            Effect.gen(function* () {
              childPrompts.push(input)
              // A child that finishes without calling `review_submit_batch` leaves its batch unreviewed.
              if (mode === "silent") return
              // Simulate the child review sub-agent submitting structured results via `review_submit_batch`
              const reviewIdMatch = input.text.match(/reviewId: "([^"]+)"/)
              const batchIdMatch = input.text.match(/batchId: "([^"]+)"/)
              const findings =
                mode === "clean"
                  ? [
                      {
                        targetId: "H1",
                        file: "src/auth.ts",
                        line: 1,
                        track: "business logic" as const,
                        severity: "SUGGESTION" as const,
                        confidence: 80,
                        title: "Minor nit",
                        problem: "Non-blocking suggestion",
                        suggestion: "Optional tweak",
                      },
                    ]
                  : mode === "low-confidence"
                    ? [
                        {
                          targetId: "H1",
                          file: "src/auth.ts",
                          line: 1,
                          track: "business logic" as const,
                          severity: "WARNING" as const,
                          confidence: 40,
                          title: "Speculative strict flag concern",
                          problem: "Below the auto-fix confidence floor",
                          suggestion: "Inspect manually",
                        },
                      ]
                    : [
                        {
                          targetId: "H1",
                          file: "src/auth.ts",
                          line: 1,
                          track: "security" as const,
                          severity: "WARNING" as const,
                          confidence: 95,
                          title: "Hardcoded strict flag",
                          problem: "Strict flag cannot be toggled via config",
                          suggestion: "Read from config",
                        },
                        {
                          targetId: "H1",
                          file: "src/auth.ts",
                          line: 1,
                          track: "business logic" as const,
                          severity: "SUGGESTION" as const,
                          confidence: 80,
                          title: "Minor nit",
                          problem: "Should be excluded from blocking fix directive",
                          suggestion: "Ignore",
                        },
                      ]
              yield* submitBatch.execute(
                {
                  reviewId: reviewIdMatch![1]!,
                  batchId: batchIdMatch![1]!,
                  tracksEvaluated: ["security", "business logic"],
                  tags: ["security"],
                  risk: mode === "blocking" ? "medium" : "low",
                  findings,
                },
                {} as never,
              )
            }),
          wait: () => Effect.void,
          context: () =>
            Effect.succeed([
              { id: `msg_u${promptVersion}`, type: "user", text: "Enable strict auth" },
              {
                id: `msg_a${promptVersion}`,
                type: "assistant",
                content: [
                  {
                    type: "tool",
                    id: "call_1",
                    name: "edit",
                    state: {
                      status: "completed",
                      input: {
                        path: path.join(dir, "src", "auth.ts"),
                        oldString: "export const strict = false",
                        newString: "export const strict = true",
                      },
                      content: [{ type: "text", text: "ok" }],
                    },
                  },
                ],
              },
            ]),
          synthetic: (input: { sessionID: string; text: string; description?: string }) =>
            Effect.sync(() => {
              syntheticCalls.push(input)
            }),
        },
      } as unknown as Context

      const noticePayloads: Array<{ text?: string; description?: string; metadata?: Record<string, unknown> }> = []
      const bus = {
        publish: (_event: unknown, payload: { text?: string; description?: string; metadata?: Record<string, unknown> }) =>
          Effect.sync(() => {
            noticePayloads.push(payload)
            if (payload?.text) notices.push(payload.text)
          }),
      } as unknown as Bus.Interface

      const env = {
        location: { directory: dir, project: { directory: dir } },
        directory: dir,
        vcs: {
          get: () => Effect.succeed({ data: { provider: "git", branch: { current: "feature", default: "v2" } } }),
          status: () =>
            Effect.succeed({ data: [{ file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" as const }] }),
          diff: () => Effect.succeed({ data: currentPatches() }),
          base: () => Effect.succeed({ data: { ref: "origin/v2", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ data: ["v2", "feature"] }) },
        },
      } as unknown as Env

      let bSeq = 0
      const drain = () =>
        Effect.gen(function* () {
          const id = SessionID.make(`ses_bar_${++bSeq}`)
          const done = yield* Deferred.make<void>()
          barriers.set(id, done)
          yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: id } })
          yield* Deferred.await(done)
        })

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* registerAutoReview({ ctx, bus, env, reviewStore })

            // 1. Clean run (only SUGGESTION): spawns child session directly, publishes APPROVE notice, ZERO top-level synthetic turn!
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* drain()
            expect(createdChildren).toHaveLength(1)
            expect(createdChildren[0]!.parentID).toBe(rootSessionID)
            // Batch payload is inlined in the initial prompt: inspect diff -> submit, no `review_get_batch` round-trip.
            expect(childPrompts[0]!.text).toContain("- export const strict = false")
            expect(childPrompts[0]!.text).toContain("+ export const strict = true")
            expect(childPrompts[0]!.text).not.toContain("1. Call `review_get_batch`")
            expect(syntheticCalls).toHaveLength(0)
            expect(notices.some((n) => n.includes("APPROVE (0 blocking issues"))).toBe(true)
            const startNotice = noticePayloads.find((n) => n.description?.startsWith("Auto-review cycle 1/2:"))
            expect(startNotice).toBeDefined()
            expect(startNotice!.text).toBe("")
            expect(startNotice!.metadata?.uiOnly).toBe(true)
            expect(startNotice!.metadata?.markdown).toContain("```mermaid")

            // 2. Blocking run (1 WARNING + 1 SUGGESTION): injects focused fix directive containing ONLY the WARNING!
            mode = "blocking"
            patchVersion = 2
            promptVersion = 2
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* drain()
            expect(createdChildren).toHaveLength(2)
            expect(syntheticCalls).toHaveLength(1)
            expect(syntheticCalls[0]!.text).toContain("Hardcoded strict flag")
            expect(syntheticCalls[0]!.text).not.toContain("Minor nit")

            // 3. Child finishes without submitting: the cycle must NOT approve an incomplete review.
            mode = "silent"
            patchVersion = 3
            promptVersion = 3
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* drain()
            expect(createdChildren).toHaveLength(3)
            expect(syntheticCalls).toHaveLength(1)
            expect(notices.some((n) => n.includes("INCOMPLETE") && n.includes("missing B1"))).toBe(true)
            expect(notices.at(-1)!.includes("APPROVE")).toBe(false)

            // 4. A CRITICAL/WARNING below the confidence floor is surfaced but never auto-fixed or approved blindly.
            mode = "low-confidence"
            patchVersion = 4
            promptVersion = 4
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* drain()
            expect(syntheticCalls).toHaveLength(1)
            expect(notices.at(-1)).toContain("1 lower-confidence finding(s) not auto-fixed")
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("extractCurrentTurnTouchedFiles captures v2 edit/write/patch tools and preserves files edited before steered user prompts", () => {
    const dir = "/repo"
    const messages = [
      // Prior completed turn (must be excluded)
      { id: "msg_0", type: "user", text: "Earlier task" },
      {
        id: "msg_1",
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "c0",
            name: "edit",
            state: {
              status: "completed",
              input: { path: "/repo/src/prior-turn.ts", oldString: "a", newString: "b" },
              content: [],
            },
          },
        ],
      },
      { id: "msg_2", type: "idle", outcome: "succeeded" },
      // Current turn: initial prompt + edit + patch, then steered user prompt + follow-up without edits
      { id: "msg_3", type: "user", text: "Implement auth and cleanup" },
      {
        id: "msg_4",
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "c1",
            name: "edit",
            state: {
              status: "completed",
              input: { path: "/repo/src/auth.ts", oldString: "a", newString: "b" },
              content: [],
            },
          },
          {
            type: "tool",
            id: "c2",
            name: "write",
            state: {
              status: "completed",
              input: { path: "src/new-util.ts", content: "export const ok = true\n" },
              content: [],
            },
          },
          {
            type: "tool",
            id: "c3",
            name: "patch",
            state: {
              status: "completed",
              input: {
                patchText: [
                  "*** Begin Patch",
                  "*** Add File: src/added.ts",
                  "+export const added = 1",
                  "*** Delete File: src/removed.ts",
                  "*** Update File: src/old-name.ts",
                  "*** Move to: src/new-name.ts",
                  "@@",
                  "-export const x = 1",
                  "+export const x = 2",
                  "*** End Patch",
                ].join("\n"),
              },
              content: [],
            },
          },
        ],
      },
      { id: "msg_5", type: "user", text: "Also run the tests" },
      { id: "msg_6", type: "assistant", content: [{ type: "text", text: "All tests pass." }] },
      { id: "msg_7", type: "idle", outcome: "succeeded" },
    ] as unknown as SessionMessage.Info[]

    const touched = extractCurrentTurnTouchedFiles({ messages, directory: dir })
    expect(touched.has("src/prior-turn.ts")).toBe(false)
    expect(touched.has("src/auth.ts")).toBe(true)
    expect(touched.has("src/new-util.ts")).toBe(true)
    expect(touched.has("src/added.ts")).toBe(true)
    expect(touched.has("src/removed.ts")).toBe(true)
    expect(touched.has("src/old-name.ts")).toBe(true)
    expect(touched.has("src/new-name.ts")).toBe(true)
  })

  test("review settings and resolveReviewModel enforce user-wins precedence with live availability fallback", async () => {
    expect(parseAutoReviewArgs("--model anthropic/claude-haiku-4-5")).toEqual({
      kind: "model",
      value: "anthropic/claude-haiku-4-5",
    })
    expect(parseModelFlag("default")).toEqual({ kind: "clear" })
    expect(parseModelFlag("not-a-model")).toEqual({ kind: "invalid", raw: "not-a-model" })
    const parsed = parseModelFlag("anthropic/claude-haiku-4-5")
    expect(parsed.kind).toBe("set")

    const storage = memoryStorage()
    const userAutoRef = Model.Ref.make({
      providerID: Provider.ID.make("anthropic"),
      id: Model.ID.make("claude-haiku-4-5"),
    })
    const repoAutoRef = Model.Ref.make({
      providerID: Provider.ID.make("openai"),
      id: Model.ID.make("gpt-5-mini"),
    })
    const staleRef = Model.Ref.make({
      providerID: Provider.ID.make("removed"),
      id: Model.ID.make("old-model"),
    })
    const smallInfo = {
      providerID: Provider.ID.make("anthropic"),
      id: Model.ID.make("claude-haiku-small"),
    } as unknown as Model.Info

    const written = await Effect.runPromise(writeReviewSettings(storage, { autoReviewModel: userAutoRef }))
    expect(written.autoReviewModel).toEqual(userAutoRef)
    expect((await Effect.runPromise(readReviewSettings(storage))).autoReviewModel).toEqual(userAutoRef)

    const parentSessionID = SessionID.make("ses_model_parent")
    const fakeCtx = {
      storage,
      agent: {
        list: () => Effect.succeed({ data: [{ id: "autoreview", model: repoAutoRef }] }),
      },
      session: {
        get: () => Effect.succeed({ model: userAutoRef }),
      },
    } as unknown as Context

    const fakeModelService = {
      available: () =>
        Effect.succeed([
          { providerID: userAutoRef.providerID, id: userAutoRef.id },
          { providerID: repoAutoRef.providerID, id: repoAutoRef.id },
        ] as unknown as readonly Model.Info[]),
      default: () => Effect.succeed(smallInfo),
      small: () => Effect.succeed(smallInfo),
    } as unknown as Model.Interface

    // 1. User storage override wins over repo agents.autoreview.model
    const winner = await Effect.runPromise(
      resolveReviewModel(fakeCtx, parentSessionID, true).pipe(Effect.provideService(Model.Service, fakeModelService)),
    )
    expect(winner).toEqual(userAutoRef)

    // 2. Stale/unavailable user override safely falls back to the next available tier (repo agent model)
    await Effect.runPromise(writeReviewSettings(storage, { autoReviewModel: staleRef }))
    const fallbackRepo = await Effect.runPromise(
      resolveReviewModel(fakeCtx, parentSessionID, true).pipe(Effect.provideService(Model.Service, fakeModelService)),
    )
    expect(fallbackRepo).toEqual(repoAutoRef)

    // 3. When no configured override is available, /autoreview falls back to Model.Service.small(providerID)
    const noAgentCtx = { ...fakeCtx, agent: { list: () => Effect.succeed({ data: [] }) } } as unknown as Context
    const fallbackSmall = await Effect.runPromise(
      resolveReviewModel(noAgentCtx, parentSessionID, true).pipe(Effect.provideService(Model.Service, fakeModelService)),
    )
    expect(fallbackSmall).toEqual(
      Model.Ref.make({ providerID: smallInfo.providerID, id: smallInfo.id }),
    )
  })
})

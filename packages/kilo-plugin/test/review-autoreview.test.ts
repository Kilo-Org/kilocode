import type { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Model } from "@opencode/core/model"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Document } from "@opencode/schema/config"
import type { FileDiff } from "@opencode/schema/file-diff"
import { Provider } from "@opencode/schema/provider"
import { SessionID } from "@opencode/schema/session-id"
import type { SessionMessage } from "@opencode/schema/session-message"
import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Fiber, Option, Queue, type Schema, Stream } from "effect"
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
import { createReviewController } from "../src/review/controller"
import type { Env } from "../src/review/env"
import { buildDeterministicGraph } from "../src/review/graph"
import { extractCurrentTurnTouchedFiles } from "../src/review/graph-provenance"
import { resolveReviewModel, resolveReviewParallelism } from "../src/review/graph-runner"
import { createReviewStore, makeReviewTools } from "../src/review/graph-tools"
import type { Scope } from "../src/review/scope"
import {
  DEFAULT_REVIEW_PARALLELISM,
  parseModelFlag,
  parseParallelismFlag,
  readReviewSettings,
  writeReviewSettings,
} from "../src/review/settings"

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

  test("inline auto-review includes a graph preview but no delegation, structured tools, or fixes", () => {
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

    const prompt = generateAutoReviewPrompt({ scope, graph, cycle: 1 })
    expect(prompt).toContain("AUTONOMOUS AUTO-REVIEW CYCLE 1/2")
    expect(prompt).toContain("<change-graph>")
    expect(prompt).toContain("Do NOT call the `subagent` tool")
    expect(prompt).toContain("Read the captured changes included above")
    expect(prompt).toContain("INCOMPLETE rather than APPROVE")
    expect(prompt).not.toContain("`git diff")
    expect(prompt).toContain("without making edits or calling the question tool")
    expect(prompt).not.toContain("reviewId=")
    expect(prompt).not.toContain("review_get_")
    expect(prompt).not.toContain("review_submit_batch")
    expect(prompt).not.toContain("Example question tool call")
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
      const controller = createReviewController()
      const idleEvents = await Effect.runPromise(Queue.unbounded<SessionID>())
      controller.setEmitter((event) => (!event.status.active ? Queue.offer(idleEvents, event.sessionID) : Effect.void))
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
            yield* registerAutoReview({ ctx, bus, env, reviewStore, controller })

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
            expect(yield* Queue.take(idleEvents)).toBe(rootSessionID)
            expect(syntheticCalls).toHaveLength(1)
            expect(syntheticCalls[0]!.sessionID).toBe(rootSessionID)
            expect(toolReloads).toBe(0)
            expect(reviewStore.hasRuns()).toBe(false)
            expect(syntheticCalls[0]!.description).toContain("Auto-review cycle 1/2")
            expect(syntheticCalls[0]!.text).toContain("AUTONOMOUS AUTO-REVIEW CYCLE 1/2")
            expect(syntheticCalls[0]!.text).toContain("<change-graph>")
            expect(syntheticCalls[0]!.text).toContain("src/auth.ts")
            expect(syntheticCalls[0]!.text).not.toContain("src/stale-morning.ts")
            expect(syntheticCalls[0]!.text).not.toContain("review_get_")
            expect(syntheticCalls[0]!.text).not.toContain("review_submit_batch")

            // 4. Same root session finishing again with unchanged diff MUST NOT re-trigger
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* drainEvents()
            expect(syntheticCalls).toHaveLength(1)
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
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
        agent: {
          list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
          get: (input: { agentID: string }) =>
            Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
        },
        permission: { assert: () => Effect.void },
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
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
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
      const createdChildren: { id: SessionID; parentID?: SessionID; title?: string; model?: Model.Ref }[] = []
      const childPrompts: { sessionID: SessionID; text: string }[] = []
      const syntheticCalls: { sessionID: string; text: string; description?: string }[] = []
      const notices: string[] = []

      const rootSessionID = SessionID.make("ses_root_harness")
      const reviewModel = Model.Ref.make({ providerID: Provider.ID.make("openai"), id: Model.ID.make("gpt-5-mini") })
      await Effect.runPromise(writeReviewSettings(storage, { autoReviewModel: reviewModel }))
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
        agent: {
          list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
          get: (input: { agentID: string }) =>
            Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
        },
        permission: { assert: () => Effect.void },
        command: { transform: () => Effect.void },
        tool: { reload: () => Effect.void },
        event: {
          subscribe: (filter?: { readonly types?: readonly string[] }) =>
            Stream.fromQueue(events).pipe(Stream.filter((e) => !filter?.types || filter.types.includes(e.type))),
        },
        session: {
          get: () => Effect.succeed({ id: rootSessionID, location: { directory: dir } }),
          create: (input?: { parentID?: SessionID; title?: string; model?: Model.Ref }) =>
            Effect.sync(() => {
              const id = SessionID.make(`ses_child_${createdChildren.length + 1}`)
              createdChildren.push({ id, parentID: input?.parentID, title: input?.title, model: input?.model })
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
                { sessionID: input.sessionID } as never,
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

      const controller = createReviewController()
      const idleEvents = await Effect.runPromise(Queue.unbounded<SessionID>())
      controller.setEmitter((event) => (!event.status.active ? Queue.offer(idleEvents, event.sessionID) : Effect.void))
      const waitForReviewDone = () =>
        Effect.gen(function* () {
          expect(yield* Queue.take(idleEvents)).toBe(rootSessionID)
        })

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* registerAutoReview({ ctx, bus, env, reviewStore, controller })

            // 1. Clean run (only SUGGESTION): spawns child session directly, publishes APPROVE notice, ZERO top-level synthetic turn!
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* waitForReviewDone()
            expect(createdChildren).toHaveLength(1)
            expect(createdChildren[0]!.parentID).toBe(rootSessionID)
            // Batch payload is inlined in the initial prompt: inspect diff -> submit, no `review_get_batch` round-trip.
            expect(childPrompts[0]!.text).toContain("- export const strict = false")
            expect(createdChildren[0]?.model).toEqual(reviewModel)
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
            yield* waitForReviewDone()
            expect(createdChildren).toHaveLength(2)
            expect(syntheticCalls).toHaveLength(1)
            expect(syntheticCalls[0]!.text).toContain("Hardcoded strict flag")
            expect(syntheticCalls[0]!.text).not.toContain("Minor nit")

            // 3. Child finishes without submitting: the cycle must NOT approve an incomplete review.
            mode = "silent"
            patchVersion = 3
            promptVersion = 3
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* waitForReviewDone()
            expect(createdChildren).toHaveLength(3)
            expect(syntheticCalls).toHaveLength(1)
            expect(notices.some((n) => n.includes("INCOMPLETE") && n.includes("missing B1"))).toBe(true)
            expect(notices.at(-1)!.includes("APPROVE")).toBe(false)

            // 4. A CRITICAL/WARNING below the confidence floor is surfaced but never auto-fixed or approved blindly.
            mode = "low-confidence"
            patchVersion = 4
            promptVersion = 4
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* waitForReviewDone()
            expect(syntheticCalls).toHaveLength(1)
            expect(notices.at(-1)).toContain("1 lower-confidence finding(s) not auto-fixed")
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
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

    // 4. --inherit-model walks up parentID to the top-level session and preserves both model and variant
    const rootModelRef = Model.Ref.make({
      providerID: Provider.ID.make("anthropic"),
      id: Model.ID.make("claude-opus-4"),
      variant: Model.VariantID.make("high"),
    })
    await Effect.runPromise(writeReviewSettings(storage, { reviewModel: userAutoRef }))
    const rootSessionID = SessionID.make("ses_root_model")
    const childSessionID = SessionID.make("ses_child_model")
    const hierarchyCtx = {
      ...fakeCtx,
      session: {
        get: ({ sessionID }: { sessionID: SessionID }) =>
          Effect.succeed(
            sessionID === childSessionID
              ? { id: childSessionID, parentID: rootSessionID, model: repoAutoRef }
              : { id: rootSessionID, model: rootModelRef },
          ),
      },
    } as unknown as Context
    const inherited = await Effect.runPromise(
      resolveReviewModel(hierarchyCtx, childSessionID, false, { inheritModel: true }).pipe(
        Effect.provideService(Model.Service, fakeModelService),
      ),
    )
    expect(inherited).toEqual(rootModelRef)

    // 5. --inherit-model with --variant overrides only the variant on top of the inherited model
    const inheritedWithVariant = await Effect.runPromise(
      resolveReviewModel(hierarchyCtx, childSessionID, false, {
        inheritModel: true,
        variant: Model.VariantID.make("low"),
      }).pipe(Effect.provideService(Model.Service, fakeModelService)),
    )
    expect(inheritedWithVariant).toEqual(
      Model.Ref.make({
        providerID: rootModelRef.providerID,
        id: rootModelRef.id,
        variant: Model.VariantID.make("low"),
      }),
    )

    // 6. parseModelFlag supports optional #variant
    const withVariant = parseModelFlag("anthropic/claude-sonnet-4#high")
    expect(withVariant).toEqual({
      kind: "set",
      model: Model.Ref.make({
        providerID: Provider.ID.make("anthropic"),
        id: Model.ID.make("claude-sonnet-4"),
        variant: Model.VariantID.make("high"),
      }),
    })
  })

  test("resolveReviewParallelism enforces explicit > user storage > kilo.json config > default precedence and /autoreview --parallelism", async () => {
    expect(parseParallelismFlag("default")).toEqual({ kind: "clear" })
    expect(parseParallelismFlag("4")).toEqual({ kind: "set", value: 4 })
    expect(parseParallelismFlag("0")).toEqual({ kind: "invalid", raw: "0" })
    expect(parseParallelismFlag("65")).toEqual({ kind: "invalid", raw: "65" })
    expect(parseParallelismFlag("abc")).toEqual({ kind: "invalid", raw: "abc" })
    expect(parseAutoReviewArgs("--parallelism 6")).toEqual({ kind: "parallelism", value: "6" })
    expect(parseAutoReviewArgs("--cancel")).toEqual({ kind: "cancel" })

    const storage = memoryStorage()
    const fakeCtx = { storage } as unknown as Context
    const parsedConfig = KiloConfigPolicy.parse({ review: { parallelism: 6 } }, {})!
    const fakeConfigService = {
      entries: () => Effect.succeed([new Document({ type: "document", info: parsedConfig })]),
    } as unknown as Config.Interface

    // 1. Built-in default when neither storage nor config specifies parallelism
    expect(await Effect.runPromise(resolveReviewParallelism(fakeCtx))).toBe(DEFAULT_REVIEW_PARALLELISM)

    // 2. kilo.json (`review.parallelism`) applies when user storage is unset
    expect(
      await Effect.runPromise(
        resolveReviewParallelism(fakeCtx).pipe(Effect.provideService(Config.Service, fakeConfigService)),
      ),
    ).toBe(6)

    // 3. User runtime storage override wins over kilo.json config
    const written = await Effect.runPromise(writeReviewSettings(storage, { reviewParallelism: 3 }))
    expect(written.reviewParallelism).toBe(3)
    expect(
      await Effect.runPromise(
        resolveReviewParallelism(fakeCtx).pipe(Effect.provideService(Config.Service, fakeConfigService)),
      ),
    ).toBe(3)

    // 4. Explicit per-run override wins over both user storage and kilo.json
    expect(
      await Effect.runPromise(
        resolveReviewParallelism(fakeCtx, 10).pipe(Effect.provideService(Config.Service, fakeConfigService)),
      ),
    ).toBe(10)

    // 5. Clearing user storage falls back to kilo.json config again
    await Effect.runPromise(writeReviewSettings(storage, { reviewParallelism: null }))
    expect(
      await Effect.runPromise(
        resolveReviewParallelism(fakeCtx).pipe(Effect.provideService(Config.Service, fakeConfigService)),
      ),
    ).toBe(6)
  })

  test("cancelling an in-progress /autoreview stops before unallocated chunks spawn and aborts the turn", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-autoreview-cancel-"))
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" })
      await mkdir(path.join(dir, "src"), { recursive: true })
      const pad = (prefix: string, len: number) => `${prefix}_${"x".repeat(Math.max(0, len - prefix.length - 1))}`
      const makeLargePatch = (file: string, sym: string) =>
        `--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,3 @@\n-export const ${sym} = 0\n+export const ${sym} = 1\n+// ${pad("a", 6500)}\n+// ${pad("b", 6500)}\n`
      await writeFile(path.join(dir, "src", "a.ts"), "export const a = 1\n")
      await writeFile(path.join(dir, "src", "b.ts"), "export const b = 1\n")
      await writeFile(path.join(dir, "src", "c.ts"), "export const c = 1\n")

      const storage = memoryStorage()
      await Effect.runPromise(writeReviewSettings(storage, { autoReviewEnabled: true, reviewParallelism: 1 }))
      const events = await Effect.runPromise(Queue.unbounded<{ type: string; data: Record<string, unknown> }>())
      const rootSessionID = SessionID.make("ses_autoreview_cancel_root")
      const patches: FileDiff.Info[] = [
        { file: "src/a.ts", patch: makeLargePatch("src/a.ts", "a"), additions: 3, deletions: 1, status: "modified" },
        { file: "src/b.ts", patch: makeLargePatch("src/b.ts", "b"), additions: 3, deletions: 1, status: "modified" },
        { file: "src/c.ts", patch: makeLargePatch("src/c.ts", "c"), additions: 3, deletions: 1, status: "modified" },
      ]

      const createdChildren: string[] = []
      const interruptedChildren: string[] = []
      const syntheticFixes: string[] = []
      const busNotices: string[] = []
      const firstChildStarted = await Effect.runPromise(Deferred.make<void>())
      const cancelledNotice = await Effect.runPromise(Deferred.make<void>())
      const commands = new Map<string, { execute: (cmd: { sessionID: SessionID; prompt: { text: string }; delivery: "steer" | "queue" }) => Effect.Effect<void, unknown> }>()

      const controller = createReviewController()
      const ctx = {
        storage,
        agent: {
          list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
          get: (input: { agentID: string }) =>
            Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
        },
        permission: { assert: () => Effect.void },
        command: {
          transform: (fn: (editor: { add: (cmd: { name: string; execute: (cmd: { sessionID: SessionID; prompt: { text: string }; delivery: "steer" | "queue" }) => Effect.Effect<void, unknown> }) => void }) => void) =>
            Effect.sync(() => {
              fn({
                add: (cmd) => {
                  commands.set(cmd.name, cmd)
                },
              })
            }),
        },
        event: { subscribe: () => Stream.fromQueue(events) },
        session: {
          get: () => Effect.succeed({ id: rootSessionID, location: { directory: dir } }),
          context: () =>
            Effect.succeed([
              { id: "msg_u1", type: "user", text: "Update a, b, c" },
              {
                id: "msg_a1",
                type: "assistant",
                content: patches.map((p, idx) => ({
                  type: "tool",
                  id: `call_${idx}`,
                  name: "edit",
                  state: {
                    status: "completed",
                    input: {
                      path: path.join(dir, p.file),
                      oldString: "export const x = 0",
                      newString: "export const x = 1",
                    },
                    content: [{ type: "text", text: "ok" }],
                  },
                })),
              },
            ]),
          create: () =>
            Effect.sync(() => {
              const id = SessionID.make(`ses_auto_child_${createdChildren.length + 1}`)
              createdChildren.push(id)
              return { id }
            }),
          prompt: () => Deferred.succeed(firstChildStarted, undefined).pipe(Effect.as({})),
          wait: () => Effect.never,
          interrupt: (input: { sessionID: string }) =>
            Effect.sync(() => {
              interruptedChildren.push(input.sessionID)
              return { interrupted: true }
            }),
          synthetic: (input: { text: string }) =>
            Effect.sync(() => {
              syntheticFixes.push(input.text)
            }),
        },
      } as unknown as Context

      const bus = {
        publish: (_event: unknown, payload: { text?: string }) =>
          Effect.gen(function* () {
            if (payload?.text) {
              busNotices.push(payload.text)
              if (payload.text === "Auto-review cancelled.") {
                yield* Deferred.succeed(cancelledNotice, undefined)
              }
            }
          }),
      } as unknown as Bus.Interface

      const env = {
        location: { directory: dir, project: { directory: dir } },
        directory: dir,
        vcs: {
          get: () => Effect.succeed({ data: { provider: "git", branch: { current: "feature", default: "v2" } } }),
          status: () => Effect.succeed({ data: patches.map((p) => ({ file: p.file, additions: p.additions, deletions: p.deletions, status: p.status })) }),
          diff: () => Effect.succeed({ data: patches }),
          base: () => Effect.succeed({ data: { ref: "origin/v2", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ data: ["v2", "feature"] }) },
        },
      } as unknown as Env

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* registerAutoReview({ ctx, bus, env, reviewStore: createReviewStore(), controller })
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* Deferred.await(firstChildStarted)
            // Only 1 of 3 chunks was allocated because reviewParallelism is 1.
            expect(createdChildren).toHaveLength(1)

            // Cancel via `/autoreview --cancel`
            yield* commands.get("autoreview")!.execute({
              sessionID: rootSessionID,
              prompt: { text: "--cancel" },
              delivery: "steer",
            })
            yield* Deferred.await(cancelledNotice)

            expect(createdChildren).toHaveLength(1)
            expect(interruptedChildren).toEqual(createdChildren)
            expect(syntheticFixes).toEqual([])
            expect(busNotices.some((n) => n.includes("APPROVE") || n.includes("INCOMPLETE"))).toBe(false)
            expect(controller.isActive(rootSessionID)).toBe(false)
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("session.execution.interrupted(user) cancels an in-flight /autoreview without blocking behind the event stream", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-autoreview-event-cancel-"))
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" })
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(path.join(dir, "src", "auth.ts"), "export const strict = true\n")

      const storage = memoryStorage()
      await Effect.runPromise(writeReviewSettings(storage, { autoReviewEnabled: true, reviewParallelism: 1 }))
      const events = await Effect.runPromise(Queue.unbounded<{ type: string; data: Record<string, unknown> }>())
      const rootSessionID = SessionID.make("ses_autoreview_event_cancel")
      const patches: FileDiff.Info[] = [
        {
          file: "src/auth.ts",
          patch:
            "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = true\n",
          additions: 1,
          deletions: 1,
          status: "modified",
        },
      ]

      const createdChildren: string[] = []
      const interruptedChildren: string[] = []
      const childStarted = await Effect.runPromise(Deferred.make<void>())
      const cancelledNotice = await Effect.runPromise(Deferred.make<void>())
      const controller = createReviewController()

      const ctx = {
        storage,
        agent: {
          list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
          get: (input: { agentID: string }) =>
            Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
        },
        permission: { assert: () => Effect.void },
        command: { transform: () => Effect.void },
        event: { subscribe: () => Stream.fromQueue(events) },
        session: {
          get: () => Effect.succeed({ id: rootSessionID, location: { directory: dir } }),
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
                      input: { path: path.join(dir, "src/auth.ts"), oldString: "false", newString: "true" },
                      content: [{ type: "text", text: "ok" }],
                    },
                  },
                ],
              },
            ]),
          create: () =>
            Effect.sync(() => {
              const id = SessionID.make(`ses_event_cancel_child_${createdChildren.length + 1}`)
              createdChildren.push(id)
              return { id }
            }),
          prompt: () => Deferred.succeed(childStarted, undefined).pipe(Effect.as({})),
          wait: () => Effect.never,
          interrupt: (input: { sessionID: string }) =>
            Effect.sync(() => {
              interruptedChildren.push(input.sessionID)
              return { interrupted: true }
            }),
          synthetic: () => Effect.void,
        },
      } as unknown as Context

      const bus = {
        publish: (_event: unknown, payload: { text?: string }) =>
          payload?.text === "Auto-review cancelled." ? Deferred.succeed(cancelledNotice, undefined) : Effect.void,
      } as unknown as Bus.Interface

      const env = {
        location: { directory: dir, project: { directory: dir } },
        directory: dir,
        vcs: {
          get: () => Effect.succeed({ data: { provider: "git", branch: { current: "feature", default: "v2" } } }),
          status: () =>
            Effect.succeed({ data: [{ file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" }] }),
          diff: () => Effect.succeed({ data: patches }),
          base: () => Effect.succeed({ data: { ref: "origin/v2", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ data: ["v2", "feature"] }) },
        },
      } as unknown as Env

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* registerAutoReview({ ctx, bus, env, reviewStore: createReviewStore(), controller })
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* Deferred.await(childStarted)

            // User interrupts the session while auto-review is running; the event stream must not be blocked.
            yield* Queue.offer(events, {
              type: "session.execution.interrupted",
              data: { sessionID: rootSessionID, reason: "user" },
            })
            const cancelled = yield* Deferred.await(cancelledNotice).pipe(Effect.timeoutOption("500 millis"))
            expect(Option.isSome(cancelled)).toBe(true)
            expect(interruptedChildren).toEqual(createdChildren)
            expect(controller.isActive(rootSessionID)).toBe(false)
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("cancelled or failed auto-review cycle does not poison lastReviewedHash for future turns, and failure aborts the current turn", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-autoreview-rollback-"))
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" })
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(path.join(dir, "src", "auth.ts"), "export const strict = true\n")

      const storage = memoryStorage()
      await Effect.runPromise(writeReviewSettings(storage, { autoReviewEnabled: true, reviewParallelism: 1 }))
      const events = await Effect.runPromise(Queue.unbounded<{ type: string; data: Record<string, unknown> }>())
      const rootSessionID = SessionID.make("ses_autoreview_rollback")
      const controller = createReviewController()
      const idleEvents = await Effect.runPromise(Queue.unbounded<SessionID>())
      controller.setEmitter((event) => (!event.status.active ? Queue.offer(idleEvents, event.sessionID) : Effect.void))

      let promptId = "msg_u1"
      let patchText =
        "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = true\n"
      let mode: "block-until-cancel" | "complete" | "fail-synthetic" = "block-until-cancel"
      let childCount = 0
      const syntheticCalls: string[] = []
      const childStarted = await Effect.runPromise(Deferred.make<void>())
      const reviewStore = createReviewStore()
      const [, , submitBatch] = makeReviewTools(reviewStore)

      const ctx = {
        storage,
        agent: {
          list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
          get: (input: { agentID: string }) =>
            Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
        },
        permission: { assert: () => Effect.void },
        command: { transform: () => Effect.void },
        event: { subscribe: () => Stream.fromQueue(events) },
        session: {
          get: () => Effect.succeed({ id: rootSessionID, location: { directory: dir } }),
          context: () =>
            Effect.succeed([
              { id: promptId, type: "user", text: "Update auth" },
              {
                id: `msg_a_${promptId}`,
                type: "assistant",
                content: [
                  {
                    type: "tool",
                    id: "call_1",
                    name: "edit",
                    state: {
                      status: "completed",
                      input: { path: path.join(dir, "src/auth.ts"), oldString: "false", newString: "true" },
                      content: [{ type: "text", text: "ok" }],
                    },
                  },
                ],
              },
            ]),
          create: () =>
            Effect.sync(() => {
              childCount += 1
              return { id: SessionID.make(`ses_rollback_child_${childCount}`) }
            }),
          prompt: (input: { sessionID: SessionID; text: string }) =>
            Effect.gen(function* () {
              if (mode === "block-until-cancel") {
                yield* Deferred.succeed(childStarted, undefined)
                return {} as never
              }
              const reviewIdMatch = input.text.match(/reviewId: "([^"]+)"/)
              const batchIdMatch = input.text.match(/batchId: "([^"]+)"/)
              yield* submitBatch.execute(
                {
                  reviewId: reviewIdMatch![1]!,
                  batchId: batchIdMatch![1]!,
                  tracksEvaluated: ["business logic"],
                  tags: ["business logic"],
                  risk: mode === "fail-synthetic" ? "medium" : "low",
                  findings:
                    mode === "fail-synthetic"
                      ? [
                          {
                            targetId: "H1",
                            file: "src/auth.ts",
                            line: 1,
                            track: "business logic",
                            severity: "WARNING",
                            confidence: 95,
                            title: "Trigger synthetic",
                            problem: "Forces synthetic delivery",
                            suggestion: "Fix",
                          },
                        ]
                      : [],
                },
                { sessionID: input.sessionID } as never,
              )
              return {} as never
            }),
          wait: () => (mode === "block-until-cancel" ? Effect.never : Effect.void),
          interrupt: () => Effect.succeed({ interrupted: true }),
          synthetic: (input: { text: string }) =>
            mode === "fail-synthetic"
              ? Effect.fail(new Error("synthetic delivery failed"))
              : Effect.sync(() => {
                  syntheticCalls.push(input.text)
                }),
        },
      } as unknown as Context

      const bus = { publish: () => Effect.void } as unknown as Bus.Interface
      const env = {
        location: { directory: dir, project: { directory: dir } },
        directory: dir,
        vcs: {
          get: () => Effect.succeed({ data: { provider: "git", branch: { current: "feature", default: "v2" } } }),
          status: () =>
            Effect.succeed({ data: [{ file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" }] }),
          diff: () =>
            Effect.succeed({
              data: [{ file: "src/auth.ts", patch: patchText, additions: 1, deletions: 1, status: "modified" }],
            }),
          base: () => Effect.succeed({ data: { ref: "origin/v2", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ data: ["v2", "feature"] }) },
        },
      } as unknown as Env

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* registerAutoReview({ ctx, bus, env, reviewStore, controller })

            // 1. Turn 1 starts auto-review on patch A and is cancelled before finishing.
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* Deferred.await(childStarted)
            yield* controller.cancel(rootSessionID)
            expect(yield* Queue.take(idleEvents)).toBe(rootSessionID)
            expect(childCount).toBe(1)

            // 2. Turn 2 (new human prompt) with the EXACT same unreviewed patch A must NOT skip as "unchanged".
            promptId = "msg_u2"
            mode = "fail-synthetic"
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            const turn2Done = yield* Queue.take(idleEvents).pipe(Effect.timeoutOption("500 millis"))
            expect(Option.isSome(turn2Done)).toBe(true)
            expect(childCount).toBe(2)

            // 3. Turn 2 failed with a non-interrupt error -> same turn must be aborted even when diff changes to patch B.
            patchText =
              "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = Boolean(2)\n"
            mode = "complete"
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            const unexpectedCycle2 = yield* Queue.take(idleEvents).pipe(Effect.timeoutOption("150 millis"))
            expect(Option.isNone(unexpectedCycle2)).toBe(true)
            expect(childCount).toBe(2)

            // 4. Turn 3 (new human prompt) reverting back to patch A must still review patch A (failed Turn 2 did not poison hash).
            promptId = "msg_u3"
            patchText =
              "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = true\n"
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            const turn3Done = yield* Queue.take(idleEvents).pipe(Effect.timeoutOption("500 millis"))
            expect(Option.isSome(turn3Done)).toBe(true)
            expect(childCount).toBe(3)
            expect(syntheticCalls).toEqual([])
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("new human turn completing while an auto-review cycle is in flight triggers a follow-up review once the active cycle settles", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-autoreview-superseded-"))
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" })
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(path.join(dir, "src", "auth.ts"), "export const strict = true\n")

      const storage = memoryStorage()
      await Effect.runPromise(writeReviewSettings(storage, { autoReviewEnabled: true, reviewParallelism: 1 }))
      const events = await Effect.runPromise(Queue.unbounded<{ type: string; data: Record<string, unknown> }>())
      const rootSessionID = SessionID.make("ses_autoreview_superseded")
      const controller = createReviewController()
      const idleEvents = await Effect.runPromise(Queue.unbounded<SessionID>())
      controller.setEmitter((event) => (!event.status.active ? Queue.offer(idleEvents, event.sessionID) : Effect.void))

      let promptId = "msg_u1"
      let patchText =
        "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = true\n"
      let childCount = 0
      const cycle1Started = await Effect.runPromise(Deferred.make<void>())
      const turn2Evaluated = await Effect.runPromise(Deferred.make<void>())
      const releaseCycle1 = await Effect.runPromise(Deferred.make<void>())
      const reviewStore = createReviewStore()
      const [, , submitBatch] = makeReviewTools(reviewStore)

      const ctx = {
        storage,
        agent: {
          list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
          get: (input: { agentID: string }) =>
            Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
        },
        permission: { assert: () => Effect.void },
        command: { transform: () => Effect.void },
        event: { subscribe: () => Stream.fromQueue(events) },
        session: {
          get: () => Effect.succeed({ id: rootSessionID, location: { directory: dir } }),
          context: () =>
            Effect.gen(function* () {
              if (promptId === "msg_u2") yield* Deferred.succeed(turn2Evaluated, undefined).pipe(Effect.ignore)
              return [
                { id: promptId, type: "user", text: `Update auth (${promptId})` },
                {
                  id: `msg_a_${promptId}`,
                  type: "assistant",
                  content: [
                    {
                      type: "tool",
                      id: "call_1",
                      name: "edit",
                      state: {
                        status: "completed",
                        input: { path: path.join(dir, "src/auth.ts"), oldString: "false", newString: "true" },
                        content: [{ type: "text", text: "ok" }],
                      },
                    },
                  ],
                },
              ]
            }),
          create: () =>
            Effect.sync(() => {
              childCount += 1
              return { id: SessionID.make(`ses_superseded_child_${childCount}`) }
            }),
          prompt: (input: { sessionID: SessionID; text: string }) =>
            Effect.gen(function* () {
              const reviewIdMatch = input.text.match(/reviewId: "([^"]+)"/)
              const batchIdMatch = input.text.match(/batchId: "([^"]+)"/)
              if (childCount === 1) {
                yield* Deferred.succeed(cycle1Started, undefined)
                yield* Deferred.await(releaseCycle1)
              }
              yield* submitBatch.execute(
                {
                  reviewId: reviewIdMatch![1]!,
                  batchId: batchIdMatch![1]!,
                  tracksEvaluated: ["business logic"],
                  tags: ["business logic"],
                  risk: "low",
                  findings: [],
                },
                { sessionID: input.sessionID } as never,
              )
              return {} as never
            }),
          wait: () => Effect.void,
          interrupt: () => Effect.succeed({ interrupted: true }),
          synthetic: () => Effect.void,
        },
      } as unknown as Context

      const bus = { publish: () => Effect.void } as unknown as Bus.Interface
      const env = {
        location: { directory: dir, project: { directory: dir } },
        directory: dir,
        vcs: {
          get: () => Effect.succeed({ data: { provider: "git", branch: { current: "feature", default: "v2" } } }),
          status: () =>
            Effect.succeed({ data: [{ file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" }] }),
          diff: () =>
            Effect.succeed({
              data: [{ file: "src/auth.ts", patch: patchText, additions: 1, deletions: 1, status: "modified" }],
            }),
          base: () => Effect.succeed({ data: { ref: "origin/v2", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ data: ["v2", "feature"] }) },
        },
      } as unknown as Env

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* registerAutoReview({ ctx, bus, env, reviewStore, controller })

            // 1. Human turn 1 triggers Cycle 1 and pauses mid-fan-out.
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            yield* Deferred.await(cycle1Started)
            expect(childCount).toBe(1)

            // 2. While Cycle 1 is still in flight, human turn 2 completes with new edits.
            promptId = "msg_u2"
            patchText =
              "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = Boolean(1)\n"
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })
            // Wait until the forked watcher reads Turn 2's context and synchronously records pendingRerun in evaluate().
            yield* Deferred.await(turn2Evaluated)
            yield* Effect.yieldNow
            expect(childCount).toBe(1)

            // 3. Releasing Cycle 1 must finish Turn 1 AND automatically run Cycle 1 for Turn 2.
            yield* Deferred.succeed(releaseCycle1, undefined)
            const firstDone = yield* Queue.take(idleEvents).pipe(Effect.timeoutOption("500 millis"))
            const secondDone = yield* Queue.take(idleEvents).pipe(Effect.timeoutOption("500 millis"))
            expect(Option.isSome(firstDone)).toBe(true)
            expect(Option.isSome(secondDone)).toBe(true)
            expect(childCount).toBe(2)
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("publishes a status notice when controller is busy with another active review", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-autoreview-busy-"))
    try {
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(path.join(dir, "src/auth.ts"), "export const strict = true\n")
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" })

      const storage = memoryStorage()
      await Effect.runPromise(writeAutoReviewEnabled(storage, true))

      const rootSessionID = SessionID.make("ses_root_busy")
      const events = await Effect.runPromise(
        Queue.unbounded<{ type: "session.execution.succeeded"; data: { sessionID: SessionID } }>(),
      )
      const noticePublished = await Effect.runPromise(Deferred.make<string>())
      const controller = createReviewController()
      const releaseManual = await Effect.runPromise(Deferred.make<void>())
      const manualClaimed = await Effect.runPromise(Deferred.make<void>())

      const ctx = {
        storage,
        agent: {
          list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
          get: (input: { agentID: string }) =>
            Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
        },
        permission: { assert: () => Effect.void },
        command: { transform: () => Effect.void },
        event: { subscribe: () => Stream.fromQueue(events) },
        session: {
          get: () =>
            Effect.succeed({
              id: rootSessionID,
              parentID: undefined,
              location: { directory: dir, workspaceID: undefined },
            }),
          context: () =>
            Effect.succeed([
              { id: "msg_u1", type: "user", text: "Update auth" },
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
                      input: { path: path.join(dir, "src/auth.ts"), oldString: "false", newString: "export const strict = true" },
                      content: [{ type: "text", text: "ok" }],
                    },
                  },
                ],
              },
            ]),
          create: () => Effect.die(new Error("should not spawn child when busy")),
          wait: () => Effect.void,
          synthetic: () => Effect.void,
          prompt: () => Effect.void,
        },
      } as unknown as Context

      const bus = {
        publish: (_event: unknown, payload: { description?: string }) =>
          Effect.gen(function* () {
            if (payload.description?.includes("Auto-review skipped")) {
              yield* Deferred.succeed(noticePublished, payload.description).pipe(Effect.ignore)
            }
          }),
      } as unknown as Bus.Interface

      const env = {
        location: { directory: dir, project: { directory: dir } },
        directory: dir,
        vcs: {
          get: () => Effect.succeed({ data: { provider: "git", branch: { current: "feature", default: "v2" } } }),
          status: () =>
            Effect.succeed({ data: [{ file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" }] }),
          diff: () =>
            Effect.succeed({
              data: [
                {
                  file: "src/auth.ts",
                  patch: "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = true\n",
                  additions: 1,
                  deletions: 1,
                  status: "modified",
                },
              ],
            }),
          base: () => Effect.succeed({ data: { ref: "origin/v2", source: "default" as const } }),
          branch: { list: () => Effect.succeed({ data: ["v2", "feature"] }) },
        },
      } as unknown as Env

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* registerAutoReview({ ctx, bus, env, reviewStore: createReviewStore(), controller })

            // Hold the session review slot with an in-progress manual review.
            const manualFiber = yield* controller
              .run({
                sessionID: rootSessionID,
                kind: "manual",
                work: () =>
                  Deferred.succeed(manualClaimed, undefined).pipe(Effect.andThen(Deferred.await(releaseManual))),
              })
              .pipe(Effect.forkScoped)

            yield* Deferred.await(manualClaimed)
            yield* Queue.offer(events, { type: "session.execution.succeeded", data: { sessionID: rootSessionID } })

            const description = yield* Deferred.await(noticePublished)
            expect(description).toBe("Auto-review skipped: another review is already running for this session.")

            yield* Deferred.succeed(releaseManual, undefined)
            yield* Fiber.await(manualFiber)
          }),
        ),
      )
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("controller reports cancelled even when work exits immediately after setRunning returns false", async () => {
    const controller = createReviewController()
    const sessionID = SessionID.make("ses_cancel_race")

    const outcome = await Effect.runPromise(
      controller.run({
        sessionID,
        kind: "manual",
        work: (handle) =>
          Effect.gen(function* () {
            yield* controller.cancel(sessionID)
            const started = yield* handle.setRunning({ reviewId: "rev_race_1", totalBatches: 2 })
            expect(started).toBe(false)
            return true
          }),
      }),
    )

    expect(outcome).toEqual({ kind: "cancelled", reviewId: null })
  })
})

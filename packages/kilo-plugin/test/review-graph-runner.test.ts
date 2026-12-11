import { Model } from "@opencode/core/model"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { FileDiff } from "@opencode/schema/file-diff"
import type { Permission } from "@opencode/schema/permission"
import { Provider } from "@opencode/schema/provider"
import { SessionID } from "@opencode/schema/session-id"
import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Fiber, type Schema } from "effect"
import { TestClock } from "effect/testing"
import { buildDeterministicGraph } from "../src/review/graph"
import { packReviewBatches } from "../src/review/graph-format"
import {
  formatBatchWrapUpPrompt,
  resolveReviewModel,
  runHarnessBatchFanOut,
} from "../src/review/graph-runner"
import { createReviewStore, makeReviewTools } from "../src/review/graph-tools"
import type { Scope } from "../src/review/scope"
import { writeReviewSettings } from "../src/review/settings"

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

function makeSingleBatchFixture(parentSessionID: SessionID) {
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
  const batches = packReviewBatches(graph)
  const store = createReviewStore()
  const run = store.register({ graph, batches, parentSessionID })
  const scope: Scope = {
    target: "uncommitted",
    files: [{ file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" }],
    size: { lines: 2, files: 1, tier: "small" },
    patches,
  }
  return { store, run, scope }
}

describe("review graph-runner harness", () => {
  test("soft wrap-up steer fires before hard timeout and lets the child submit and finish cleanly", async () => {
    const parentSessionID = SessionID.make("ses_wrapup_parent")
    const { store, run, scope } = makeSingleBatchFixture(parentSessionID)
    const [, , submitBatch] = makeReviewTools(store)

    const prompts: { sessionID: SessionID; text: string; delivery?: string }[] = []
    const interrupted: SessionID[] = []
    const childStarted = await Effect.runPromise(Deferred.make<void>())
    const steerReceived = await Effect.runPromise(Deferred.make<void>())
    const releaseWait = await Effect.runPromise(Deferred.make<void>())

    const ctx = {
      storage: memoryStorage(),
      agent: {
        list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
        get: (input: { agentID: string }) =>
          Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
      },
      permission: { assert: () => Effect.void },
      session: {
        get: () => Effect.succeed({ id: parentSessionID }),
        create: () => Effect.succeed({ id: SessionID.make("ses_wrapup_child") }),
        prompt: (input: { sessionID: SessionID; text: string; delivery?: string }) =>
          Effect.gen(function* () {
            prompts.push(input)
            if (prompts.length === 1) {
              yield* Deferred.succeed(childStarted, undefined)
              return {} as never
            }
            // Simulate the child obeying the wrap-up steer by submitting its findings and finishing.
            yield* submitBatch.execute(
              {
                reviewId: run.reviewId,
                batchId: "B1",
                tracksEvaluated: ["security"],
                tags: ["security"],
                risk: "low",
                findings: [],
              },
              { sessionID: input.sessionID } as never,
            )
            yield* Deferred.succeed(steerReceived, undefined)
            yield* Deferred.succeed(releaseWait, undefined)
            return {} as never
          }),
        wait: () => Deferred.await(releaseWait),
        interrupt: (input: { sessionID: SessionID }) =>
          Effect.sync(() => {
            interrupted.push(input.sessionID)
            return { interrupted: true }
          }),
      },
    } as unknown as Context

    const summary = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* runHarnessBatchFanOut({
          ctx,
          parentSessionID,
          run,
          scope,
          childWaitTimeout: "5 minutes",
          childWrapUpDelay: "3 minutes",
        }).pipe(Effect.forkChild({ startImmediately: true }))

        yield* Deferred.await(childStarted)
        // Just before 3 minutes: no wrap-up steer yet.
        yield* TestClock.adjust("179 seconds")
        expect(prompts).toHaveLength(1)

        // Crossing 3 minutes triggers the steered wrap-up prompt before the 5-minute hard timeout.
        yield* TestClock.adjust("1 second")
        yield* Deferred.await(steerReceived)
        return yield* Fiber.join(fiber)
      }).pipe(Effect.provide(TestClock.layer())),
    )

    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toEqual({
      sessionID: SessionID.make("ses_wrapup_child"),
      text: formatBatchWrapUpPrompt(run.reviewId, "B1"),
      delivery: "steer",
    })
    expect(interrupted).toEqual([])
    expect(summary.submittedBatches).toEqual(["B1"])
    expect(summary.missingBatches).toEqual([])
  })

  test("soft wrap-up timer cancels cleanly when the child finishes early and never sends a steer", async () => {
    const parentSessionID = SessionID.make("ses_early_parent")
    const { store, run, scope } = makeSingleBatchFixture(parentSessionID)
    const [, , submitBatch] = makeReviewTools(store)

    const prompts: { sessionID: SessionID; text: string; delivery?: string }[] = []
    const interrupted: SessionID[] = []

    const ctx = {
      storage: memoryStorage(),
      agent: {
        list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
        get: (input: { agentID: string }) =>
          Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
      },
      permission: { assert: () => Effect.void },
      session: {
        get: () => Effect.succeed({ id: parentSessionID }),
        create: () => Effect.succeed({ id: SessionID.make("ses_early_child") }),
        prompt: (input: { sessionID: SessionID; text: string; delivery?: string }) =>
          Effect.gen(function* () {
            prompts.push(input)
            yield* submitBatch.execute(
              {
                reviewId: run.reviewId,
                batchId: "B1",
                tracksEvaluated: ["business logic"],
                tags: [],
                risk: "low",
                findings: [],
              },
              { sessionID: input.sessionID } as never,
            )
            return {} as never
          }),
        wait: () => Effect.void,
        interrupt: (input: { sessionID: SessionID }) =>
          Effect.sync(() => {
            interrupted.push(input.sessionID)
            return { interrupted: true }
          }),
      },
    } as unknown as Context

    const summary = await Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* runHarnessBatchFanOut({
          ctx,
          parentSessionID,
          run,
          scope,
          childWaitTimeout: "5 minutes",
          childWrapUpDelay: "3 minutes",
        })
        // Advance far past both delays to prove the wrap-up fiber was cancelled and never fires later.
        yield* TestClock.adjust("10 minutes")
        return result
      }).pipe(Effect.provide(TestClock.layer())),
    )

    expect(prompts).toHaveLength(1)
    expect(prompts[0]!.delivery).toBeUndefined()
    expect(interrupted).toEqual([])
    expect(summary.submittedBatches).toEqual(["B1"])
  })

  test("soft wrap-up skips steering if the child already submitted and hard timeout still interrupts unresponsive children", async () => {
    const parentSessionID = SessionID.make("ses_timeout_parent")

    // Case 1: Child submits before wrap-up delay fires while still finalizing its response -> no redundant steer.
    const alreadySubmitted = makeSingleBatchFixture(parentSessionID)
    const [, , submitAlready] = makeReviewTools(alreadySubmitted.store)
    const alreadyPrompts: { text: string; delivery?: string }[] = []
    const releaseAlready = await Effect.runPromise(Deferred.make<void>())
    const alreadyStarted = await Effect.runPromise(Deferred.make<void>())

    const alreadyCtx = {
      storage: memoryStorage(),
      agent: {
        list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
        get: (input: { agentID: string }) =>
          Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
      },
      permission: { assert: () => Effect.void },
      session: {
        get: () => Effect.succeed({ id: parentSessionID }),
        create: () => Effect.succeed({ id: SessionID.make("ses_already_child") }),
        prompt: (input: { sessionID: SessionID; text: string; delivery?: string }) =>
          Effect.gen(function* () {
            alreadyPrompts.push(input)
            yield* submitAlready.execute(
              {
                reviewId: alreadySubmitted.run.reviewId,
                batchId: "B1",
                tracksEvaluated: ["security"],
                tags: [],
                risk: "low",
                findings: [],
              },
              { sessionID: input.sessionID } as never,
            )
            yield* Deferred.succeed(alreadyStarted, undefined)
            return {} as never
          }),
        wait: () => Deferred.await(releaseAlready),
      },
    } as unknown as Context

    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* runHarnessBatchFanOut({
          ctx: alreadyCtx,
          parentSessionID,
          run: alreadySubmitted.run,
          scope: alreadySubmitted.scope,
          childWaitTimeout: "5 minutes",
          childWrapUpDelay: "3 minutes",
        }).pipe(Effect.forkChild({ startImmediately: true }))

        yield* Deferred.await(alreadyStarted)
        yield* TestClock.adjust("210 seconds")
        expect(alreadyPrompts).toHaveLength(1)
        yield* Deferred.succeed(releaseAlready, undefined)
        yield* Fiber.join(fiber)
      }).pipe(Effect.provide(TestClock.layer())),
    )

    // Case 2: Child ignores the wrap-up steer -> hard timeout still interrupts the child and marks the batch missing.
    const stuck = makeSingleBatchFixture(parentSessionID)
    const stuckPrompts: { text: string; delivery?: string }[] = []
    const stuckInterrupted: SessionID[] = []
    const stuckStarted = await Effect.runPromise(Deferred.make<void>())

    const stuckCtx = {
      storage: memoryStorage(),
      agent: {
        list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
        get: (input: { agentID: string }) =>
          Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
      },
      permission: { assert: () => Effect.void },
      session: {
        get: () => Effect.succeed({ id: parentSessionID }),
        create: () => Effect.succeed({ id: SessionID.make("ses_stuck_child") }),
        prompt: (input: { text: string; delivery?: string }) =>
          Effect.gen(function* () {
            stuckPrompts.push(input)
            if (stuckPrompts.length === 1) yield* Deferred.succeed(stuckStarted, undefined)
            return {} as never
          }),
        wait: () => Effect.never,
        interrupt: (input: { sessionID: SessionID }) =>
          Effect.sync(() => {
            stuckInterrupted.push(input.sessionID)
            return { interrupted: true }
          }),
      },
    } as unknown as Context

    const stuckSummary = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* runHarnessBatchFanOut({
          ctx: stuckCtx,
          parentSessionID,
          run: stuck.run,
          scope: stuck.scope,
          childWaitTimeout: "100 seconds",
        }).pipe(Effect.forkChild({ startImmediately: true }))

        yield* Deferred.await(stuckStarted)
        // Derived wrap-up fires at 65% (65s) when only childWaitTimeout is customized.
        yield* TestClock.adjust("65 seconds")
        expect(stuckPrompts).toHaveLength(2)
        expect(stuckPrompts[1]!.delivery).toBe("steer")

        // Reaching 100s triggers the hard timeout and interrupts the child.
        yield* TestClock.adjust("35 seconds")
        return yield* Fiber.join(fiber)
      }).pipe(Effect.provide(TestClock.layer())),
    )

    expect(stuckInterrupted).toEqual([SessionID.make("ses_stuck_child")])
    expect(stuckSummary.submittedBatches).toEqual([])
    expect(stuckSummary.missingBatches).toEqual(["B1"])
  })

  test("harness fan-out spawns read-only reviewers with the initiating session's restrictions", async () => {
    const parentSessionID = SessionID.make("ses_spawn_parent")
    const { run, scope } = makeSingleBatchFixture(parentSessionID)
    const created: { agent?: string; permissions?: readonly Permission.Rule[] }[] = []
    const asserted: unknown[] = []

    const ctx = {
      storage: memoryStorage(),
      agent: {
        list: () => Effect.succeed({ data: [{ id: "build", mode: "primary", permissions: [] }] }),
        get: (input: { agentID: string }) =>
          Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
      },
      permission: {
        assert: (input: unknown) => Effect.sync(() => void asserted.push(input)),
      },
      session: {
        get: () =>
          Effect.succeed({
            id: parentSessionID,
            permissions: [
              { action: "read", resource: "secrets/*", effect: "deny" },
              { action: "shell", resource: "*", effect: "ask" },
            ],
          }),
        create: (input: { agent?: string; permissions?: readonly Permission.Rule[] }) => {
          created.push(input)
          return Effect.succeed({ id: SessionID.make("ses_spawn_child") })
        },
        prompt: () => Effect.void,
        wait: () => Effect.void,
      },
    } as unknown as Context

    await Effect.runPromise(runHarnessBatchFanOut({ ctx, parentSessionID, run, scope }))

    expect(asserted).toEqual([
      expect.objectContaining({
        action: "subagent",
        resources: ["explore"],
        save: ["explore"],
        sessionID: parentSessionID,
      }),
    ])
    expect(created).toHaveLength(1)
    expect(created[0]?.agent).toBe("explore")
    expect(created[0]?.permissions?.[0]).toEqual({ action: "*", resource: "*", effect: "deny" })
    expect(created[0]?.permissions).toContainEqual({
      action: "review_submit_batch",
      resource: "*",
      effect: "allow",
    })
    expect(created[0]?.permissions).toContainEqual({ action: "read", resource: "secrets/*", effect: "deny" })
    expect(created[0]?.permissions).toContainEqual({ action: "shell", resource: "*", effect: "deny" })
  })

  test("harness fan-out creates no child when the initiating agent cannot delegate", async () => {
    const parentSessionID = SessionID.make("ses_denied_parent")
    const { run, scope } = makeSingleBatchFixture(parentSessionID)
    let creates = 0

    const ctx = {
      storage: memoryStorage(),
      agent: {
        get: (input: { agentID: string }) =>
          Effect.succeed({ data: { id: input.agentID, mode: "subagent" } }),
      },
      permission: { assert: () => Effect.fail(new Error("delegation denied")) },
      session: {
        get: () => Effect.succeed({ id: parentSessionID }),
        create: () => {
          creates += 1
          return Effect.succeed({ id: SessionID.make("ses_denied_child") })
        },
        prompt: () => Effect.void,
        wait: () => Effect.void,
      },
    } as unknown as Context

    const summary = await Effect.runPromise(runHarnessBatchFanOut({ ctx, parentSessionID, run, scope }))

    expect(creates).toBe(0)
    expect(summary.submittedBatches).toEqual([])
    expect(summary.missingBatches).toEqual(["B1"])
  })

  test("resolveReviewModel strips heavy inherited reasoning variants unless explicitly requested or configured", async () => {
    const parentSessionID = SessionID.make("ses_variant_parent")
    const makeCtx = (parentModel: Model.Ref, storage = memoryStorage()) =>
      ({
        storage,
        agent: { list: () => Effect.succeed({ data: [] }) },
        session: {
          get: () => Effect.succeed({ id: parentSessionID, model: parentModel }),
        },
      }) as unknown as Context

    const opusMax = Model.Ref.make({
      providerID: Provider.ID.make("anthropic"),
      id: Model.ID.make("claude-opus-4"),
      variant: Model.VariantID.make("max"),
    })
    const opusHigh = Model.Ref.make({
      providerID: Provider.ID.make("anthropic"),
      id: Model.ID.make("claude-opus-4"),
      variant: Model.VariantID.make("high"),
    })
    const opusXHigh = Model.Ref.make({
      providerID: Provider.ID.make("anthropic"),
      id: Model.ID.make("claude-opus-4"),
      variant: Model.VariantID.make("xhigh"),
    })
    const opusMedium = Model.Ref.make({
      providerID: Provider.ID.make("anthropic"),
      id: Model.ID.make("claude-opus-4"),
      variant: Model.VariantID.make("medium"),
    })
    const opusPlain = Model.Ref.make({
      providerID: Provider.ID.make("anthropic"),
      id: Model.ID.make("claude-opus-4"),
    })

    // 1. Implicit parent fallback strips heavy variants (max, high, xhigh)
    expect(await Effect.runPromise(resolveReviewModel(makeCtx(opusMax), parentSessionID, false))).toEqual(opusPlain)
    expect(await Effect.runPromise(resolveReviewModel(makeCtx(opusHigh), parentSessionID, false))).toEqual(opusPlain)
    expect(await Effect.runPromise(resolveReviewModel(makeCtx(opusXHigh), parentSessionID, false))).toEqual(opusPlain)

    // 2. Implicit parent fallback preserves non-heavy variants (e.g. medium)
    expect(await Effect.runPromise(resolveReviewModel(makeCtx(opusMedium), parentSessionID, false))).toEqual(opusMedium)

    // 3. Explicit --variant flag is preserved even when heavy
    expect(
      await Effect.runPromise(
        resolveReviewModel(makeCtx(opusMax), parentSessionID, false, { variant: Model.VariantID.make("max") }),
      ),
    ).toEqual(opusMax)

    // 4. Explicit --inherit-model preserves the parent's heavy variant
    expect(
      await Effect.runPromise(resolveReviewModel(makeCtx(opusMax), parentSessionID, false, { inheritModel: true })),
    ).toEqual(opusMax)

    // 5. Explicit --model ...#variant is preserved
    const explicitModelMax = Model.Ref.make({
      providerID: Provider.ID.make("openai"),
      id: Model.ID.make("gpt-5"),
      variant: Model.VariantID.make("max"),
    })
    expect(
      await Effect.runPromise(
        resolveReviewModel(makeCtx(opusMax), parentSessionID, false, { model: explicitModelMax }),
      ),
    ).toEqual(explicitModelMax)

    // 6. Stored review/model with explicit #variant is preserved
    const storedModelHigh = Model.Ref.make({
      providerID: Provider.ID.make("anthropic"),
      id: Model.ID.make("claude-sonnet-4"),
      variant: Model.VariantID.make("high"),
    })
    const storage = memoryStorage()
    await Effect.runPromise(writeReviewSettings(storage, { reviewModel: storedModelHigh }))
    expect(await Effect.runPromise(resolveReviewModel(makeCtx(opusMax, storage), parentSessionID, false))).toEqual(
      storedModelHigh,
    )
  })
})

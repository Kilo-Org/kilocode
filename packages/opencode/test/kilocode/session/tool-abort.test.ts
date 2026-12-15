import { describe, expect, test } from "bun:test"
import { Effect, Semaphore } from "effect"
import { ToolAbort } from "@/kilocode/session/tool-abort"

const promise = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("tool abort", () => {
  test("aborting interrupts a blocked tool effect and runs its finalizers", async () => {
    const controller = new AbortController()
    let cleaned = false
    let settled = false
    let started!: () => void
    const ready = new Promise<void>((resolve) => (started = resolve))
    // Mirrors Permission.ask: a Deferred wait guarded by an ensuring finalizer.
    const pending = new Map<string, unknown>([["perm-1", {}]])
    const effect = Effect.ensuring(
      Effect.gen(function* () {
        yield* Effect.sync(() => started())
        return yield* Effect.never
      }),
      Effect.sync(() => {
        pending.delete("perm-1")
        cleaned = true
      }),
    )

    const result = ToolAbort.run(promise, controller.signal, effect)
    void result.then(
      () => (settled = true),
      () => (settled = true),
    )
    await ready
    controller.abort()
    await sleep(50)

    expect(cleaned).toBe(true)
    expect(pending.size).toBe(0)
    // The processor marks the aborted tool part itself; the execute promise
    // stays pending instead of rejecting into the aborted stream.
    expect(settled).toBe(false)
  })

  test("aborting releases a per-file lock held across the blocked wait", async () => {
    const controller = new AbortController()
    const lock = Semaphore.makeUnsafe(1)
    let started!: () => void
    const ready = new Promise<void>((resolve) => (started = resolve))
    // Mirrors the edit tool: the file lock wraps the permission ask.
    const effect = lock.withPermits(1)(
      Effect.gen(function* () {
        yield* Effect.sync(() => started())
        return yield* Effect.never
      }),
    )

    void ToolAbort.run(promise, controller.signal, effect)
    await ready
    controller.abort()
    await sleep(50)

    // A later session can take the same lock instead of blocking forever.
    const taken = await Promise.race([
      Effect.runPromise(lock.withPermits(1)(Effect.succeed("taken"))),
      sleep(1000).then(() => "blocked"),
    ])
    expect(taken).toBe("taken")
  })

  test("does not start a tool whose signal is already aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    let started = false
    let settled = false

    const result = ToolAbort.run(
      promise,
      controller.signal,
      Effect.sync(() => {
        started = true
        return "done"
      }),
    )
    void result.then(
      () => (settled = true),
      () => (settled = true),
    )
    await sleep(20)

    expect(started).toBe(false)
    expect(settled).toBe(false)
  })

  test("passes through success and failure when not aborted", async () => {
    const controller = new AbortController()
    await expect(ToolAbort.run(promise, controller.signal, Effect.succeed("ok"))).resolves.toBe("ok")
    await expect(ToolAbort.run(promise, controller.signal, Effect.fail(new Error("boom")))).rejects.toThrow("boom")
    await expect(ToolAbort.run(promise, undefined, Effect.succeed("no-signal"))).resolves.toBe("no-signal")
  })
})

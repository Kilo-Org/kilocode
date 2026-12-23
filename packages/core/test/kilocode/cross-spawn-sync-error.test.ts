import { describe, expect } from "bun:test"
import { Cause, Effect, Exit, PlatformError } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { CrossSpawnSpawner } from "@opencode/util/cross-spawn-spawner"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { testEffect } from "../lib/effect"

const live = LayerNode.compile(CrossSpawnSpawner.node)
const fx = testEffect(live)

describe("cross-spawn synchronous spawn failure", () => {
  fx.effect(
    "converts synchronous launch() TypeError (empty command) into a typed PlatformError on all platforms",
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const exit = yield* Effect.exit(spawner.string(ChildProcess.make("", [])))
      expect(Exit.isFailure(exit)).toBe(true)
      if (!Exit.isFailure(exit)) return
      const failure = Cause.findErrorOption(exit.cause)
      expect(failure._tag).toBe("Some")
      if (failure._tag !== "Some") return
      expect(PlatformError.isPlatformError(failure.value)).toBe(true)
      expect(failure.value.cause).toBeInstanceOf(TypeError)
    }),
  )

  fx.effect(
    "surfaces unresolved command with newline argument as a typed PlatformError instead of a defect",
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const exit = yield* Effect.exit(
        spawner.string(ChildProcess.make("kilo-nonexistent-command-sync-error-test", ["{node}\n"])),
      )
      expect(Exit.isFailure(exit)).toBe(true)
      if (!Exit.isFailure(exit)) return
      const failure = Cause.findErrorOption(exit.cause)
      expect(failure._tag).toBe("Some")
      if (failure._tag !== "Some") return
      expect(PlatformError.isPlatformError(failure.value)).toBe(true)
    }),
  )
})

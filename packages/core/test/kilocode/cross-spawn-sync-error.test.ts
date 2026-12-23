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
    "converts synchronous launch() TypeError into a typed PlatformError instead of a defect",
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      // Windows cross-spawn >= 7.1.1 throws synchronously on cmd.exe fallback with a line break;
      // POSIX throws synchronously on an empty command (ERR_INVALID_ARG_VALUE).
      const command =
        process.platform === "win32"
          ? ChildProcess.make("kilo-nonexistent-command-sync-error-test", ["{node}\n"])
          : ChildProcess.make("", [])
      const exit = yield* Effect.exit(spawner.string(command))
      expect(Exit.isFailure(exit)).toBe(true)
      if (!Exit.isFailure(exit)) return
      const failure = Cause.findErrorOption(exit.cause)
      expect(failure._tag).toBe("Some")
      if (failure._tag !== "Some") return
      expect(PlatformError.isPlatformError(failure.value)).toBe(true)
      expect(failure.value.cause).toBeInstanceOf(TypeError)
    }),
  )
})

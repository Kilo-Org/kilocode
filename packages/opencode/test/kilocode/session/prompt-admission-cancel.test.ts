import { expect, spyOn } from "bun:test"
import { Cause, Effect, Exit, Fiber, Latch } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { AccountContextError } from "@/kilocode/permission/account-context-wire"
import { KiloSessionPromptQueue } from "@/kilocode/session/prompt-queue"
import { SessionPrompt } from "@/session/prompt"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../../lib/effect"

const it = testEffect(
  LayerNode.compile(LayerNode.group([SessionPrompt.node, Session.node, SessionProjector.node, SessionStatus.node])),
)
const config = {
  model: "test/model",
  enabled_providers: ["test"],
  provider: {
    test: {
      npm: "@ai-sdk/openai-compatible",
      options: { apiKey: "test-key", baseURL: "http://127.0.0.1:0" },
      models: { model: { name: "Test", limit: { context: 100_000, output: 10_000 } } },
    },
  },
  command: { verify: { template: "Verify the result" } },
}

for (const [name, stage] of [
  ["prompt", 1],
  ["background persistence", 3],
  ["command's nested prompt", 2],
  ["shell", 1],
  ["shell before writing messages", 2],
  ["typed denial", 1],
] as const) {
  it.instance(
    `preserves Stop during ${name} admission`,
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const status = yield* SessionStatus.Service
      const { id } = yield* sessions.create({ title: "Admission cancellation" })
      const ready = yield* Latch.make()
      const release = yield* Latch.make()
      const admit = sessions.admit
      const denied = new AccountContextError({ reason: "session_scope_changed", message: "Fixture denial" })
      let calls = 0
      using stub = spyOn(sessions, "admit").mockImplementation((target) => {
        if (target !== id || ++calls !== stage) return admit(target)
        return ready.open.pipe(
          Effect.andThen(release.await),
          Effect.andThen(name === "typed denial" ? Effect.fail(denied) : admit(target)),
        )
      })
      const work = name.startsWith("shell")
        ? prompt.shell({ sessionID: id, agent: "code", command: "echo unexpected" })
        : name === "command's nested prompt"
          ? prompt.command({ sessionID: id, command: "verify", arguments: "" })
          : prompt.prompt({
              sessionID: id,
              parts: [
                name === "background persistence"
                  ? { type: "text", text: "Background result", synthetic: true, metadata: { background: true } }
                  : { type: "text", text: "Canceled request" },
              ],
            })
      const pending = yield* work.pipe(Effect.forkChild)
      yield* awaitWithTimeout(ready.await, `${name} did not enter admission`)
      if (name === "shell before writing messages") {
        const stop = yield* prompt.cancel(id).pipe(Effect.forkChild)
        yield* pollWithTimeout(
          prompt.paused(id).pipe(Effect.map((paused) => paused || undefined)),
          "Stop did not invalidate the shell's ticket",
        )
        yield* release.open
        yield* awaitWithTimeout(Fiber.join(stop), "Stop did not finish after shell admission")
      } else {
        yield* awaitWithTimeout(prompt.cancel(id), "Stop waited for admission")
        yield* release.open
      }
      const exit = yield* awaitWithTimeout(Fiber.await(pending), "Canceled request did not finish")
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        if (name === "typed denial") expect(Cause.squash(exit.cause)).toBe(denied)
        else expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true)
      }
      expect(stub).toHaveBeenCalledTimes(stage)
      expect(yield* prompt.paused(id)).toBe(true)
      expect(yield* sessions.messages({ sessionID: id })).toEqual([])
      expect(KiloSessionPromptQueue.snapshot(id)).toEqual([])
      expect(KiloSessionPromptQueue.active(id)).toBeUndefined()
      expect((yield* status.get(id)).type).toBe("idle")
    }),
    { config },
  )
}

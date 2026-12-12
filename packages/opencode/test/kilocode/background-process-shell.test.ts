import { afterEach, describe, expect } from "bun:test"
import { Effect } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import path from "path"
import fs from "fs/promises"
import { Agent } from "../../src/agent/agent"
import { Config } from "../../src/config/config"
import { Truncate } from "../../src/tool/truncate"
import { Tool } from "../../src/tool/tool"
import { MessageID, SessionID } from "../../src/session/schema"
import { BackgroundProcess } from "../../src/kilocode/background-process"
import { BackgroundProcessTool } from "../../src/kilocode/tool/background-process"
import { disposeAllInstances, provideTmpdirInstance, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  LayerNode.compile(LayerNode.group([Config.node, Truncate.node, Agent.node, CrossSpawnSpawner.node])),
)

// A shell named `bash` that records every invocation, then delegates to the
// real bash. Asserting on the marker proves WHICH shell path was resolved,
// independent of the host platform (the original bug was Windows-only).
// The wrapper is a POSIX `#!/bin/sh` script that child_process.spawn cannot exec
// on Windows (no .exe/.cmd shim), so every case that uses it is skipped there.
async function wrapper(dir: string, name = "wrap") {
  const real = Bun.which("bash") ?? "/bin/bash"
  const bin = path.join(dir, name)
  await fs.mkdir(bin, { recursive: true })
  const file = path.join(bin, "bash")
  const marker = path.join(dir, `${name}-marker`)
  await Bun.write(file, `#!/bin/sh\necho invoked >> '${marker}'\nexec '${real}' "$@"\n`)
  await fs.chmod(file, 0o755)
  return { file, marker }
}

async function lines(file: string) {
  const text = await Bun.file(file)
    .text()
    .catch(() => "")
  return text.split("\n").filter(Boolean).length
}

async function until(check: () => Promise<boolean>, message = "timed out") {
  const end = Date.now() + 5_000
  while (Date.now() < end) {
    if (await check()) return
    await Bun.sleep(50)
  }
  throw new Error(message)
}

function context(sessionID: SessionID) {
  return {
    sessionID,
    messageID: MessageID.ascending(),
    callID: "call",
    agent: "code",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
    ask: () => Effect.void,
  } satisfies Tool.Context
}

const unix = process.platform === "win32" ? it.live.skip : it.live
const timeout = 30_000

afterEach(async () => {
  await disposeAllInstances()
})

describe("background_process shell resolution", () => {
  unix(
    "start uses the configured shell",
    () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        const shell = yield* Effect.promise(() => wrapper(dir))
        yield* provideTmpdirInstance(
          () =>
            Effect.gen(function* () {
              const tool = yield* Tool.init(yield* BackgroundProcessTool)
              const sessionID = SessionID.descending()
              const result = yield* tool.execute({ action: "start", command: "echo configured" }, context(sessionID))
              expect(result.metadata.processID).toBeDefined()
              yield* Effect.promise(() =>
                until(async () => (await lines(shell.marker)) === 1, "configured shell was not invoked"),
              )
              yield* Effect.promise(() => BackgroundProcess.stopSession(sessionID))
            }),
          { config: { shell: shell.file } },
        )
      }),
    timeout,
  )

  unix(
    "restart uses the configured shell",
    () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        const shell = yield* Effect.promise(() => wrapper(dir))
        yield* provideTmpdirInstance(
          () =>
            Effect.gen(function* () {
              const tool = yield* Tool.init(yield* BackgroundProcessTool)
              const sessionID = SessionID.descending()
              const ctx = context(sessionID)
              const started = yield* tool.execute({ action: "start", command: "sleep 30" }, ctx)
              yield* Effect.promise(() =>
                until(async () => (await lines(shell.marker)) === 1, "configured shell was not invoked"),
              )
              yield* tool.execute({ action: "restart", id: started.metadata.processID }, ctx)
              yield* Effect.promise(() =>
                until(async () => (await lines(shell.marker)) === 2, "configured shell was not used for restart"),
              )
              yield* Effect.promise(() => BackgroundProcess.stopSession(sessionID))
            }),
          { config: { shell: shell.file } },
        )
      }),
    timeout,
  )

  unix(
    "without a configured shell the default shell is used",
    () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        const shell = yield* Effect.promise(() => wrapper(dir))
        yield* provideTmpdirInstance(() =>
          Effect.gen(function* () {
            const tool = yield* Tool.init(yield* BackgroundProcessTool)
            const sessionID = SessionID.descending()
            const out = path.join(dir, "out")
            const result = yield* tool.execute(
              { action: "start", command: `echo default > '${out}'`, ready: undefined },
              context(sessionID),
            )
            expect(result.metadata.processID).toBeDefined()
            yield* Effect.promise(() =>
              until(async () => (await Bun.file(out).exists()) && (await Bun.file(out).text()) !== ""),
            )
            expect(yield* Effect.promise(() => lines(shell.marker))).toBe(0)
            yield* Effect.promise(() => BackgroundProcess.stopSession(sessionID))
          }),
        )
      }),
    timeout,
  )

  unix(
    "explicit opts.shell wins over the default and the configured shell",
    () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        const configured = yield* Effect.promise(() => wrapper(dir, "configured"))
        const explicit = yield* Effect.promise(() => wrapper(dir, "explicit"))
        yield* provideTmpdirInstance(
          () =>
            Effect.gen(function* () {
              const sessionID = SessionID.descending()
              yield* Effect.promise(() =>
                BackgroundProcess.start({ sessionID, command: "echo explicit", cwd: dir }, { shell: explicit.file }),
              )
              yield* Effect.promise(() =>
                until(async () => (await lines(explicit.marker)) === 1, "explicit shell was not invoked"),
              )
              expect(yield* Effect.promise(() => lines(configured.marker))).toBe(0)
              yield* Effect.promise(() => BackgroundProcess.stopSession(sessionID))
            }),
          { config: { shell: configured.file } },
        )
      }),
    timeout,
  )

  unix(
    "restart without expected (HTTP path) honors a provided shell",
    () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        const shell = yield* Effect.promise(() => wrapper(dir))
        yield* provideTmpdirInstance(() =>
          Effect.gen(function* () {
            const sessionID = SessionID.descending()
            const info = yield* Effect.promise(() =>
              BackgroundProcess.start({ sessionID, command: "sleep 30", cwd: dir }),
            )
            expect(yield* Effect.promise(() => lines(shell.marker))).toBe(0)
            yield* Effect.promise(() => BackgroundProcess.restart(info.id, { shell: shell.file }))
            yield* Effect.promise(() =>
              until(async () => (await lines(shell.marker)) === 1, "configured shell was not invoked"),
            )
            yield* Effect.promise(() => BackgroundProcess.stopSession(sessionID))
          }),
        )
      }),
    timeout,
  )
})

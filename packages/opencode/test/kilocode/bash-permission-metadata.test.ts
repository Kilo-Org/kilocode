// regression test for bash permission metadata.command
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { describe, expect, test } from "bun:test"
import { Effect, Layer, ManagedRuntime } from "effect"
import { ShellTool } from "../../src/tool/shell"
import { provideTestInstance } from "../fixture/fixture"
import { tmpdir } from "../fixture/fixture"
import { Shell } from "@opencode-ai/core/shell"
import { SessionID, MessageID } from "../../src/session/schema"
import type { Permission } from "../../src/permission"
import { Agent } from "../../src/agent/agent"
import { Truncate } from "../../src/tool/truncate"
import * as CrossSpawnSpawner from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Plugin } from "../../src/plugin"
import { Config } from "../../src/config/config"
import { RuntimeFlags } from "../../src/effect/runtime-flags"

const runtime = ManagedRuntime.make(
  Layer.mergeAll(
    AppNodeBuilder.build(CrossSpawnSpawner.node),
    AppNodeBuilder.build(FSUtil.node),
    AppNodeBuilder.build(Plugin.node),
    AppNodeBuilder.build(Truncate.node),
    AppNodeBuilder.build(Agent.node),
    AppNodeBuilder.build(Config.node),
    RuntimeFlags.layer(),
  ),
)

Shell.acceptable.reset()

const baseCtx = {
  sessionID: SessionID.make("ses_test"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "code",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const capture = (requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">>) => ({
  ...baseCtx,
  ask: (req: Omit<Permission.Request, "id" | "sessionID" | "tool">) =>
    Effect.sync(() => {
      requests.push(req)
    }),
})

describe("bash permission metadata.command", () => {
  test("permission prompt shows raw command without tool name prefix", async () => {
    await using tmp = await tmpdir()
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const bash = await runtime.runPromise(ShellTool.pipe(Effect.flatMap((info) => info.init())))
        const requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">> = []
        const command = "echo hello"
        await Effect.runPromise(bash.execute({ command, description: "Echo hello" }, capture(requests)))

        const bashReq = requests.find((r) => r.permission === "bash")
        expect(bashReq).toBeDefined()
        expect(bashReq!.metadata.command).toBe(command)
      },
    })
  })

  test.skipIf(process.platform === "win32").each([
    ["single quoted", "cat << 'EOF'\n$HOME\nEOF", "cat << 'EOF'__HOME_EOF"],
    ["double quoted", 'cat << "EOF"\n$HOME\nEOF', 'cat << "EOF"__HOME_EOF'],
    ["escaped", "cat << \\EOF\n$HOME\nEOF", "cat << \\EOF__HOME_EOF"],
    ["unquoted", "cat << EOF\n$HOME\nEOF", "cat << EOF_$HOME_EOF"],
  ] as const)("marks %s heredocs", async (_, command, pattern) => {
    await using tmp = await tmpdir()
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const bash = await runtime.runPromise(ShellTool.pipe(Effect.flatMap((info) => info.init())))
        const requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">> = []
        await Effect.runPromise(bash.execute({ command }, capture(requests)))

        const req = requests.find((item) => item.permission === "bash")
        expect(req?.metadata.heredoc).toBe(true)
        expect(req?.metadata.command).toBe(command)
        // The pattern masks the inert heredoc body (newlines and literal operators)
        // so a read-only heredoc is not denied, while metadata.command stays raw.
        expect(req?.patterns).toEqual([pattern])
        expect(req?.always).toEqual(["cat *"])
      },
    })
  })

  // kilocode_change start - regression: default-allowed cp/mv must not
  // overwrite protected project config without an edit prompt (#17543)
  test.each([
    ["cp notes/cfg.json kilo.json", ["kilo.json"]],
    ["mv notes/cfg.json kilo.jsonc", ["kilo.jsonc"]],
    ["cp notes/kilo.json .", ["kilo.json"]],
    ["rm kilo.json", ["kilo.json"]],
    ["cp kilo.json notes/backup.json", []],
    ["cp notes/cfg.json notes/out.json", []],
    ["cat kilo.json", []],
  ] as const)("config edit prompt for %s", async (command, expected) => {
    await using tmp = await tmpdir()
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const bash = await runtime.runPromise(ShellTool.pipe(Effect.flatMap((info) => info.init())))
        const requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">> = []
        await Effect.runPromise(bash.execute({ command, description: "config target" }, capture(requests)))

        const edit = requests.find((item) => item.permission === "edit")
        if (expected.length === 0) {
          expect(edit).toBeUndefined()
        } else {
          expect(edit?.patterns).toEqual([...expected])
          expect(edit?.always).toEqual([])
        }
      },
    })
  })
  // kilocode_change end

  test("omits heredoc metadata for ordinary commands", async () => {
    await using tmp = await tmpdir()
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const bash = await runtime.runPromise(ShellTool.pipe(Effect.flatMap((info) => info.init())))
        const requests: Array<Omit<Permission.Request, "id" | "sessionID" | "tool">> = []
        await Effect.runPromise(bash.execute({ command: "echo hello" }, capture(requests)))

        const req = requests.find((item) => item.permission === "bash")
        expect(req?.metadata.heredoc).toBeUndefined()
      },
    })
  })
})

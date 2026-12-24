import { afterEach, describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect } from "effect"
import fs from "fs/promises"
import path from "path"
import { LSP } from "@/lsp/lsp"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Global } from "@opencode-ai/core/global"
import { Permission } from "@/permission"
import { Truncate } from "@/tool/truncate"
import { Tool } from "@/tool/tool"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Format } from "../../src/format"
import { Agent } from "../../src/agent/agent"
import { Instruction } from "../../src/session/instruction"
import { SessionID, MessageID } from "../../src/session/schema"
import { WriteTool } from "../../src/tool/write"
import { EditTool } from "../../src/tool/edit"
import { ReadTool } from "../../src/tool/read"
import { ApplyPatchTool } from "../../src/tool/apply_patch"
import { disposeAllInstances, provideInstanceEffect, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

afterEach(async () => {
  await disposeAllInstances()
})

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      LSP.node,
      FSUtil.node,
      EventV2Bridge.node,
      Format.node,
      CrossSpawnSpawner.node,
      Truncate.node,
      Agent.node,
      Instruction.node,
    ]),
  ),
)

const asking = () => {
  const asked: { permission: string; patterns: readonly string[] }[] = []
  const ctx: Tool.Context = {
    sessionID: SessionID.make("ses_test-file-permission"),
    messageID: MessageID.make("msg_test"),
    callID: "",
    agent: "code",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
    ask: (req) => Effect.sync(() => void asked.push({ permission: req.permission, patterns: req.patterns })),
  }
  return { asked, ctx }
}

const execute = Effect.fn("FilePermissionPatternTest.execute")(function* (
  tool: Tool.Info,
  args: any,
  ctx: Tool.Context,
) {
  const ready = yield* Tool.init(tool)
  return yield* ready.execute(args, ctx)
})

const glob = (p: string) =>
  process.platform === "win32" ? FSUtil.normalizePathPattern(p) : p.replaceAll("\\", "/")

it.instance(
  "uses the git worktree for a nested instance",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const nested = path.join(directory, "packages", "app")
      yield* Effect.promise(() => fs.mkdir(nested, { recursive: true }))
      const { asked, ctx } = asking()

      yield* execute(yield* WriteTool, { filePath: path.join(nested, "src", "x.ts"), content: "x\n" }, ctx).pipe(
        provideInstanceEffect(nested),
      )
      expect(asked.filter((a) => a.permission === "edit")).toEqual([
        { permission: "edit", patterns: [path.join("packages", "app", "src", "x.ts")] },
      ])
    }),
  { git: true },
)

it.instance("asks for an outside path relative to a non-git instance", () =>
  Effect.gen(function* () {
    const { directory } = yield* TestInstance
    const nested = path.join(directory, "project")
    yield* Effect.promise(() => fs.mkdir(nested))
    const { asked, ctx } = asking()

    yield* execute(yield* WriteTool, { filePath: "../plans/x.md", content: "x\n" }, ctx).pipe(
      provideInstanceEffect(nested),
    )
    expect(asked).toEqual([
      { permission: "external_directory", patterns: [glob(path.join(directory, "plans", "*"))] },
      { permission: "edit", patterns: [path.join("..", "plans", "x.md")] },
    ])
  }),
)

// A project outside git has worktree "/". Rules such as ".local/*.md" are
// written from the project directory, so the patterns they meet must be too.
describe.each([
  ["outside git", false],
  ["in a git repository", true],
])("file permission patterns %s", (_label, git) => {
  it.instance(
    "are relative to the project directory",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const target = path.join(directory, ".local", "test", "note.md")
        const { asked, ctx } = asking()

        yield* execute(yield* WriteTool, { filePath: target, content: "zero\n" }, ctx)
        yield* execute(yield* EditTool, { filePath: target, oldString: "zero", newString: "one" }, ctx)
        yield* execute(
          yield* ApplyPatchTool,
          {
            patchText: ["*** Begin Patch", `*** Update File: ${target}`, "@@", "-one", "+two", "*** End Patch"].join(
              "\n",
            ),
          },
          ctx,
        )
        yield* execute(yield* ReadTool, { filePath: target }, ctx)
        yield* Effect.promise(() => fs.rm(target))

        expect(asked.filter((a) => a.permission === "edit" || a.permission === "read")).toEqual([
          { permission: "edit", patterns: [path.join(".local", "test", "note.md")] },
          { permission: "edit", patterns: [path.join(".local", "test", "note.md")] },
          { permission: "edit", patterns: [".local/test/note.md"] },
          { permission: "read", patterns: [path.join(".local", "test", "note.md")] },
        ])
      }),
    { git },
  )

  it.instance(
    "match the built-in plan agent's edit rules",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const plan = yield* (yield* Agent.Service).get("plan")
        const tool = yield* WriteTool
        const stop = new Error("stop before writing")
        const files = [
          path.join(Global.Path.data, "plans", "x.md"),
          path.join(directory, ".kilo", "plans", "x.md"),
          path.join(directory, "src", "x.ts"),
          path.join(directory, "..", "elsewhere", "x.md"),
        ]
        const actions: string[][] = []
        const ctx: Tool.Context = {
          ...asking().ctx,
          agent: plan.name,
          ask: ({ permission, patterns }) => {
            if (permission !== "edit") return Effect.void
            return Effect.sync(() => {
              actions.push(patterns.map((pattern) => Permission.evaluate(permission, pattern, plan.permission).action))
              throw stop
            })
          },
        }

        for (const file of files) {
          yield* execute(tool, { filePath: file, content: "x\n" }, ctx).pipe(
            Effect.catchDefect((err) => (err === stop ? Effect.void : Effect.die(err))),
          )
        }

        expect(actions).toEqual([["allow"], ["allow"], ["deny"], ["deny"]])
      }),
    { git, config: { agent: { plan: {} } } },
  )

  it.instance(
    "include both ends of an apply_patch move",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const source = path.join(directory, "old", "note.md")
        const target = path.join(directory, ".local", "note.md")
        yield* Effect.promise(() => Bun.write(source, "one\n"))
        const { asked, ctx } = asking()

        yield* execute(
          yield* ApplyPatchTool,
          {
            patchText: [
              "*** Begin Patch",
              `*** Update File: ${source}`,
              `*** Move to: ${target}`,
              "@@",
              "-one",
              "+two",
              "*** End Patch",
            ].join("\n"),
          },
          ctx,
        )

        expect(asked.filter((a) => a.permission === "edit")).toEqual([
          { permission: "edit", patterns: ["old/note.md", ".local/note.md"] },
        ])
      }),
    { git },
  )
})

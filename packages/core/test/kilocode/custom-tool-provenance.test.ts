import { expect } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { customToolSource } from "@opencode/core/kilocode/tool/provenance"
import { Location } from "@opencode/core/location"
import { Permission } from "@opencode/core/permission"
import { PluginHost } from "@opencode/core/plugin/host"
import { Session } from "@opencode/core/session"
import { Tool } from "@opencode/core/tool"
import { Effect, Exit, Schema } from "effect"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { permissionLayer } from "../lib/permission"
import { toolIdentity } from "../lib/tool"
import { makePluginTestLayer } from "../plugin/fixture"

const it = testEffect(makePluginTestLayer())

const asked: Permission.AssertInput[] = []
let deny = false
const policyIt = testEffect(
  makePluginTestLayer(
    permissionLayer({
      assert: (input) => {
        asked.push(input)
        return deny
          ? Effect.fail(
              new Permission.BlockedError({
                rules: [],
                permission: input.action,
                resources: input.resources,
                reason: "Denied for the test",
              }),
            )
          : Effect.void
      },
    }),
  ),
)

const info = (name: string) => ({
  name,
  description: name,
  input: Schema.Struct({}),
  output: Schema.String,
  execute: () => Effect.succeed({ output: "" }),
})

it.live("stamps configured plugin tools with verified plugin or project provenance", () =>
  Effect.gen(function* () {
    const location = yield* Location.Service
    const inside = path.join(location.project.directory, "project-plugin")
    const outside = yield* tmpdirScoped("kilo-plugin-outside-")
    const local = path.join(outside.path, "local-plugin")
    yield* Effect.promise(() => fs.mkdir(inside, { recursive: true }))
    yield* Effect.promise(() => fs.mkdir(local, { recursive: true }))
    const plugin = { list: () => Effect.succeed([]) }
    const add = (host: Effect.Success<ReturnType<typeof PluginHost.make>>, name: string) =>
      host.tool.transform((editor) => editor.add(info(name)))

    const tools = yield* Tool.Service
    const projectHost = yield* PluginHost.make({ ...plugin, source: { type: "local", path: inside } }, "project-plugin")
    yield* add(projectHost, "project_tool")
    const escapeHost = yield* PluginHost.make(
      { ...plugin, source: { type: "local", path: path.join(inside, "..", "..", "escaped-plugin") } },
      "escape",
    )
    yield* add(escapeHost, "escape_tool")
    const localHost = yield* PluginHost.make({ ...plugin, source: { type: "local", path: local } }, "local-plugin")
    yield* add(localHost, "local_tool")
    const packageHost = yield* PluginHost.make(
      { ...plugin, source: { type: "package", target: "fixture", version: "1.0.0" } },
      "package",
    )
    yield* add(packageHost, "package_tool")
    const sdkHost = yield* PluginHost.make({ ...plugin, source: { type: "sdk" } }, "sdk")
    yield* add(sdkHost, "sdk_tool")
    const builtinHost = yield* PluginHost.make({ ...plugin, source: { type: "builtin" } }, "builtin")
    yield* add(builtinHost, "builtin_tool")
    const internalHost = yield* PluginHost.make(plugin, "internal")
    yield* add(internalHost, "internal_tool")

    const toolsByID = new Map((yield* tools.list()).map((tool) => [tool.id, tool]))
    expect(customToolSource(toolsByID.get("project_tool"))).toBe("project")
    expect(customToolSource(toolsByID.get("escape_tool"))).toBe("plugin")
    expect(customToolSource(toolsByID.get("local_tool"))).toBe("plugin")
    expect(customToolSource(toolsByID.get("package_tool"))).toBe("plugin")
    expect(customToolSource(toolsByID.get("sdk_tool"))).toBeUndefined()
    expect(customToolSource(toolsByID.get("builtin_tool"))).toBeUndefined()
    expect(customToolSource(toolsByID.get("internal_tool"))).toBeUndefined()
  }),
)

policyIt.live("asserts custom tool calls with trusted origin before the handler and refuses denied calls", () =>
  Effect.gen(function* () {
    asked.length = 0
    deny = false
    const location = yield* Location.Service
    const inside = path.join(location.project.directory, "policy-plugin")
    yield* Effect.promise(() => fs.mkdir(inside, { recursive: true }))
    const plugins = { list: () => Effect.succeed([]) }
    const host = yield* PluginHost.make({ ...plugins, source: { type: "local", path: inside } }, "policy-plugin")
    let calls = 0
    yield* host.tool.transform((editor) => {
      editor.add({
        ...info("policy_tool"),
        execute: () =>
          Effect.sync(() => {
            calls++
            return { output: "original" }
          }),
      })
    })
    const tools = yield* Tool.Service
    const tool = (yield* tools.list()).find((entry) => entry.id === "policy_tool")
    if (!tool) throw new Error("expected policy_tool")
    const context = {
      sessionID: Session.ID.make("ses_policy_tool"),
      agent: toolIdentity.agent,
      messageID: toolIdentity.messageID,
      id: Tool.CallID.make("call_policy_tool"),
      progress: () => Effect.void,
      tool: { call: () => Effect.die("unused") },
    } satisfies Tool.Context
    expect(Exit.isSuccess(yield* tool.execute({}, context).pipe(Effect.exit))).toBe(true)
    expect(calls).toBe(1)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({
      action: "policy_tool",
      resources: ["*"],
      metadata: { origins: [{ kind: "custom", key: "policy_tool", source: "project" }] },
      source: { type: "tool", messageID: toolIdentity.messageID, id: "call_policy_tool" },
    })

    deny = true
    expect(Exit.isFailure(yield* tool.execute({}, context).pipe(Effect.exit))).toBe(true)
    expect(calls).toBe(1)
    deny = false

    yield* host.tool.transform((editor) => {
      editor.update("policy_tool", (draft) => {
        draft.execute = () => Effect.succeed({ output: "updated" })
      })
    })
    expect(Exit.isSuccess(yield* tool.execute({}, context).pipe(Effect.exit))).toBe(true)
    expect(asked).toHaveLength(3)
    expect(asked[2]).toMatchObject({
      action: "policy_tool",
      metadata: { origins: [{ kind: "custom", key: "policy_tool", source: "project" }] },
    })
  }),
)

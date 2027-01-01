import { describe, expect } from "bun:test"
import { Mcp } from "@opencode/core/mcp/index"
import { Permission } from "@opencode/core/permission"
import { Session } from "@opencode/core/session"
import { Tool } from "@opencode/core/tool"
import { McpResourceTools } from "@opencode/core/tool/plugin/mcp-resource"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { testEffect } from "../lib/effect"
import { permissionLayer } from "../lib/permission"
import { executeTool, registerToolPlugin, toolIdentity } from "../lib/tool"
import { README } from "../mcp/fixture/server"
import { serve } from "../mcp/fixture/http"
import { remote, stdio, until, world } from "../mcp/harness"

const it = testEffect(Layer.empty)
const SESSION = Session.ID.make("ses_mcp_policy")

const setup = Effect.gen(function* () {
  const server = yield* serve({ era: "modern", events: true })
  const asked: Permission.AssertInput[] = []
  const decision: { current: Effect.Effect<void, Permission.Error> } = { current: Effect.void }
  const places = yield* world
  const permission = permissionLayer({
    assert: (input) => Effect.suspend(() => (asked.push(input), decision.current)),
  })
  const place = yield* places.open({
    servers: { fixture: remote(server.url), direct: remote(server.url, { codemode: false }) },
    permission,
  })
  yield* place.settled("fixture")
  yield* place.settled("direct")
  yield* place.mcpTool.flush
  const call = (name: string, input: Record<string, unknown> = {}) =>
    executeTool(place.tools, {
      sessionID: SESSION,
      ...toolIdentity,
      call: { type: "tool-call", id: `call_${name}`, name, input },
    })
  const run = (code: string) => call("execute", { code })
  return { server, place, tools: place.tools, permission, asked, decision, call, run }
})

const text = (value: string) => ({ type: "text" as const, text: value })

describe("MCP managed policy provenance", () => {
  it.live("keeps remote and stdio origins isolated and refuses a changed server after approval", () =>
    Effect.gen(function* () {
      const first = yield* serve({ era: "modern" })
      const second = yield* serve({ era: "modern" })
      const asked: Permission.AssertInput[] = []
      const granted = yield* Deferred.make<void>()
      let deny = false
      let hold: Deferred.Deferred<void> | undefined
      const permission = permissionLayer({
        assert: (input) => {
          asked.push(input)
          if (deny)
            return Effect.fail(
              new Permission.BlockedError({
                rules: [],
                permission: input.action,
                resources: input.resources,
                reason: "Denied for the test",
              }),
            )
          return hold ? Deferred.await(hold) : Effect.void
        },
      })
      const places = yield* world
      const place = yield* places.open({
        servers: { remote: remote(first.url), local: stdio({ era: "modern" }) },
        permission,
      })
      yield* place.settled("remote")
      yield* place.settled("local")
      yield* place.mcpTool.flush
      const call = (name: string) =>
        executeTool(place.tools, {
          sessionID: SESSION,
          ...toolIdentity,
          call: { type: "tool-call", id: `call_${name}`, name, input: {} },
        })
      expect(yield* call("remote_echo")).toMatchObject({ status: "completed" })
      expect(asked[0]).toMatchObject({ action: "remote_echo" })
      expect(asked[0]?.metadata?.origins).toEqual([{ kind: "mcp", key: "remote_echo", url: first.url }])
      expect(yield* call("local_echo")).toMatchObject({ status: "completed" })
      expect(asked[1]).toMatchObject({ action: "local_echo" })
      expect(asked[1]?.metadata?.origins).toEqual([{ kind: "mcp", key: "local_echo" }])
      deny = true
      expect(yield* call("remote_echo")).toMatchObject({ status: "error", error: { type: "permission.rejected" } })
      deny = false
      expect(first.seen.calls).toEqual(["echo"])
      expect(second.seen.calls).toEqual([])

      hold = granted
      const waiting = yield* call("remote_echo").pipe(Effect.forkScoped)
      yield* until(
        "the second permission request",
        Effect.sync(() => asked.length),
        (count) => count === 4,
      )
      hold = undefined
      yield* place.configure({ servers: { remote: remote(second.url), local: stdio({ era: "modern" }) } })
      yield* until(
        "the replacement server origin",
        place.mcp.origin("remote"),
        (origin) => origin.url === second.url,
      )
      yield* Deferred.succeed(granted, undefined)
      expect(yield* Fiber.join(waiting)).toMatchObject({
        status: "error",
        error: { message: 'MCP server "remote" changed before execution' },
      })
      expect(first.seen.calls).toEqual(["echo"])
      expect(second.seen.calls).toEqual([])
    }),
  )

  it.live("carries resource origins and refuses a denied resource read before the server", () =>
    Effect.gen(function* () {
      const { server, tools, run, asked, decision, place, permission } = yield* setup
      yield* registerToolPlugin(McpResourceTools.Plugin).pipe(
        Effect.provideService(Tool.Service, tools),
        Effect.provideService(Mcp.Service, place.mcp),
        Effect.provide(permission),
      )
      const listed = JSON.parse(
        (yield* run('return await tools.opencode.list_mcp_resources({ server: "fixture" })')).output?.output,
      )
      expect(listed.resources).toEqual([{ server: "fixture", name: "Readme", uri: README.uri }])
      expect(listed.templates.map((template: { uriTemplate: string }) => template.uriTemplate)).toEqual(["docs://{path}"])
      expect(asked.at(-1)).toMatchObject({
        action: "opencode_list_mcp_resources",
        resources: ["fixture"],
        metadata: { origins: [{ kind: "mcp", key: "fixture_*", url: server.url }] },
      })
      const read = yield* run(
        'const resource = await tools.opencode.read_mcp_resource({ server: "fixture", uri: "docs://readme" }); return resource.contents[0].text',
      )
      expect(read.content).toEqual([
        text("hello"),
        { type: "file", uri: "data:image/png;base64,aGVsbG8=", mime: "image/png" },
      ])
      expect(asked.at(-1)).toMatchObject({
        action: "opencode_read_mcp_resource",
        resources: ["fixture:docs://readme"],
        metadata: { origins: [{ kind: "mcp", key: "fixture_*", url: server.url }] },
      })
      const templateRead = yield* run(
        'const resource = await tools.opencode.read_mcp_resource({ server: "fixture", uri: "docs://notes" }); return resource.contents[0].text',
      )
      expect(templateRead.content).toEqual([text("docs://notes")])
      expect(asked.at(-1)).toMatchObject({
        action: "opencode_read_mcp_resource",
        resources: ["fixture:docs://notes"],
        metadata: { origins: [{ kind: "mcp", key: "fixture_*", url: server.url }] },
      })
      const reads = server.seen.methods.filter((method) => method === "resources/read").length
      decision.current = Effect.fail(
        new Permission.BlockedError({
          rules: [],
          permission: "opencode_read_mcp_resource",
          resources: ["fixture:docs://readme"],
          reason: "Blocked by your organization's policy",
        }),
      )
      const denied = yield* run(
        'return await tools.opencode.read_mcp_resource({ server: "fixture", uri: "docs://readme" })',
      )
      expect(denied.content).toEqual([text("Error: Blocked by your organization's policy\n    at <program>:1:14")])
      expect(server.seen.methods.filter((method) => method === "resources/read").length).toBe(reads)
      decision.current = Effect.void
    }),
  )
})

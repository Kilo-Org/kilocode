import path from "node:path"
import { expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect } from "effect"
import { MCP } from "@/mcp"
import * as McpSession from "@/kilocode/mcp/session"
import { testEffect } from "../../lib/effect"

const it = testEffect(LayerNode.compile(MCP.node))

function server(identity: string) {
  return {
    type: "local" as const,
    command: [process.execPath, path.join(import.meta.dir, "fixtures", "identity.ts")],
    environment: { MCP_IDENTITY: identity },
  }
}

it.instance("keeps same-name ACP tools, resources and instructions private in one workspace", () =>
  Effect.gen(function* () {
    const mcp = yield* MCP.Service
    const first = Effect.provideService(McpSession.Current, "ses_first")
    const second = Effect.provideService(McpSession.Current, "ses_second")

    yield* mcp.add("shared", server("workspace"))
    yield* Effect.all([first(mcp.add("tools", server("first"))), second(mcp.add("tools", server("second")))], {
      concurrency: "unbounded",
    })
    yield* second(mcp.add("private", server("only-second")))

    expect(Object.keys(yield* mcp.clients())).toEqual(["shared"])
    expect(Object.keys(yield* mcp.status())).toEqual(["shared"])
    expect(Object.keys(yield* first(mcp.clients())).sort()).toEqual(["shared", "tools"])
    expect(Object.keys(yield* second(mcp.clients())).sort()).toEqual(["private", "shared", "tools"])
    const identity = Effect.gen(function* () {
      const tools = yield* mcp.tools()
      const reply = yield* Effect.promise(() => tools.tools_whoami.client.callTool({ name: "whoami" }))
      return reply.content
    })
    expect(yield* first(identity)).toEqual([{ type: "text", text: "first" }])
    expect(yield* second(identity)).toEqual([{ type: "text", text: "second" }])
    expect((yield* first(mcp.instructions())).map((entry) => entry.instructions)).toEqual(["workspace", "first"])
    expect((yield* first(mcp.readResource("tools", "identity://current")))?.contents).toEqual([
      { uri: "identity://current", text: "first" },
    ])
    expect(yield* first(mcp.readResource("private", "identity://current"))).toBeUndefined()
    expect(yield* mcp.readResource("tools", "identity://current")).toBeUndefined()
    expect((yield* mcp.readResource("shared", "identity://current"))?.contents).toEqual([
      { uri: "identity://current", text: "workspace" },
    ])

    yield* second(mcp.disconnect("tools"))
    expect(Object.keys(yield* second(mcp.clients())).sort()).toEqual(["private", "shared"])
    expect(yield* first(identity)).toEqual([{ type: "text", text: "first" }])
  }),
)

it.instance("a failed session server cannot fall back to a workspace client with the same name", () =>
  Effect.gen(function* () {
    const mcp = yield* MCP.Service
    const session = Effect.provideService(McpSession.Current, "ses_shadow")
    yield* mcp.add("tools", server("workspace"))
    yield* session(mcp.add("tools", { type: "remote", url: "invalid", oauth: false }))
    expect(yield* session(mcp.tools())).toEqual({})
    expect(yield* session(mcp.instructions())).toEqual([])
    expect(Object.keys(yield* mcp.tools())).toEqual(["tools_whoami"])
    yield* session(mcp.disconnect("tools"))
    expect(Object.keys(yield* session(mcp.tools()))).toEqual(["tools_whoami"])
  }),
)

it.instance(
  "a private registration shadows the workspace timeout only for its own session",
  () =>
    Effect.gen(function* () {
      const mcp = yield* MCP.Service
      const session = Effect.provideService(McpSession.Current, "ses_timeout")
      yield* mcp.add("tools", server("workspace"))
      yield* session(mcp.add("tools", server("session")))
      expect((yield* mcp.tools()).tools_whoami.timeout).toBe(7000)
      expect((yield* session(mcp.tools())).tools_whoami.timeout).toBe(12000)
      yield* session(mcp.disconnect("tools"))
      expect((yield* session(mcp.tools())).tools_whoami.timeout).toBe(7000)
    }),
  {
    config: {
      mcp: { tools: { ...server("workspace"), enabled: false, timeout: 7000 } },
      experimental: { mcp_timeout: 12000 },
    },
  },
)

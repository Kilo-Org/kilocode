import type { FixtureState, McpDefinition } from "./state"

export const mcpDefinitions: McpDefinition[] = [
  { name: "catalog", tools: ["search", "private", "review"] },
  { name: "other", tools: ["search", "private"] },
]

function initialize(params: Record<string, unknown> | undefined, server: McpDefinition) {
  return {
    protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
    capabilities: {
      tools: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
    },
    serverInfo: { name: server.name, version: "1.0.0" },
  }
}

function toolList(server: McpDefinition) {
  return {
    tools: server.tools.map((tool) => ({
      name: tool,
      description: `Managed policy fixture ${server.name} ${tool}`,
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        additionalProperties: true,
      },
    })),
  }
}

function resourceList() {
  return {
    resources: [
      { uri: "doc:public", name: "Public document", mimeType: "text/plain" },
      { uri: "doc:private", name: "Private document", mimeType: "text/plain" },
    ],
  }
}

function resourceTemplates() {
  return {
    resourceTemplates: [{ uriTemplate: "doc:{name}", name: "Document template", mimeType: "text/plain" }],
  }
}

export function mcpResponse(
  server: McpDefinition,
  method: string,
  params: Record<string, unknown> | undefined,
  calls: FixtureState["calls"],
) {
  if (method === "initialize") return initialize(params, server)
  if (method === "tools/list") return toolList(server)
  if (method === "tools/call") {
    const name = typeof params?.name === "string" ? params.name : "unknown"
    calls.push({ server: server.name, tool: name, arguments: params?.arguments })
    return { content: [{ type: "text", text: `mcp-ok:${server.name}:${name}` }], isError: false }
  }
  if (method === "resources/list") return resourceList()
  if (method === "resources/templates/list") return resourceTemplates()
  if (method === "resources/read") {
    const uri = typeof params?.uri === "string" ? params.uri : "unknown"
    return { contents: [{ uri, mimeType: "text/plain", text: `mcp-resource:${server.name}:${uri}` }] }
  }
  if (method === "ping") return {}
  return undefined
}

function mcpMessage(value: unknown): { id?: string | number; method?: string; params?: Record<string, unknown> } | undefined {
  if (!value || typeof value !== "object") return undefined
  return value as { id?: string | number; method?: string; params?: Record<string, unknown> }
}

export function startMcpServer(state: FixtureState) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const matched = /^\/mcp\/([^/]+)$/.exec(url.pathname)
      if (!matched) return new Response("Not found", { status: 404 })
      const definition = mcpDefinitions.find((entry) => entry.name === matched[1])
      if (!definition) return new Response("Unknown MCP server", { status: 404 })
      if (request.method === "DELETE") return new Response(null, { status: 200 })
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 })
      const message = mcpMessage(await request.json().catch(() => undefined))
      if (!message || typeof message.method !== "string") {
        return Response.json(
          { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
          { status: 400 },
        )
      }
      if (message.id === undefined) return new Response(null, { status: 202 })
      if (message.method.startsWith("notifications/")) return new Response(null, { status: 202 })
      const result = mcpResponse(definition, message.method, message.params, state.calls)
      if (result === undefined) {
        return Response.json(
          { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } },
          { status: 200 },
        )
      }
      return Response.json({ jsonrpc: "2.0", id: message.id, result })
    },
  })
  return { server, base: () => `http://127.0.0.1:${server.port}` }
}

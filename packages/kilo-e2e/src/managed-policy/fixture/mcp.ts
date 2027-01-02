import type { FixtureState, McpDefinition } from "./state"

export const mcpDefinitions: McpDefinition[] = [
  { name: "catalog", tools: ["search", "private", "review"] },
  { name: "other", tools: ["search", "private"] },
]

type McpResponse =
  | { result: unknown }
  | { error: { code: number; message: string } }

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
): McpResponse {
  if (method === "initialize") return { result: initialize(params, server) }
  if (method === "tools/list") return { result: toolList(server) }
  if (method === "tools/call") {
    const name = typeof params?.name === "string" ? params.name : ""
    if (!server.tools.includes(name)) {
      return { error: { code: -32602, message: `Unknown tool: ${name || "<missing>"}` } }
    }
    calls.push({ server: server.name, tool: name, arguments: params?.arguments })
    return {
      result: { content: [{ type: "text", text: `mcp-ok:${server.name}:${name}` }], isError: false },
    }
  }
  if (method === "resources/list") return { result: resourceList() }
  if (method === "resources/templates/list") return { result: resourceTemplates() }
  if (method === "resources/read") {
    const uri = typeof params?.uri === "string" ? params.uri : "unknown"
    return {
      result: { contents: [{ uri, mimeType: "text/plain", text: `mcp-resource:${server.name}:${uri}` }] },
    }
  }
  if (method === "ping") return { result: {} }
  return { error: { code: -32601, message: `Method not found: ${method}` } }
}

function errorResponse(id: string | number | null, code: number, message: string, status = 200) {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status })
}

function requestId(value: unknown): string | number | null | undefined {
  if (value === undefined) return undefined
  if (value === null || typeof value === "string" || typeof value === "number") return value
  return undefined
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
      const text = await request.text()
      let payload: unknown
      try {
        payload = JSON.parse(text)
      } catch {
        return errorResponse(null, -32700, "Parse error", 400)
      }
      if (Array.isArray(payload)) return errorResponse(null, -32600, "Invalid Request")
      if (!payload || typeof payload !== "object") return errorResponse(null, -32600, "Invalid Request")
      const message = payload as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
      const id = requestId(message.id)
      if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
        return errorResponse(id ?? null, -32600, "Invalid Request")
      }
      if ("id" in message && id === undefined) return errorResponse(null, -32600, "Invalid Request")
      if (message.id === undefined) return new Response(null, { status: 202 })
      if (message.params !== undefined && (!message.params || typeof message.params !== "object" || Array.isArray(message.params))) {
        return errorResponse(id ?? null, -32602, "Invalid params")
      }
      const response = mcpResponse(
        definition,
        message.method,
        message.params as Record<string, unknown> | undefined,
        state.calls,
      )
      if ("error" in response) return errorResponse(id ?? null, response.error.code, response.error.message)
      return Response.json({ jsonrpc: "2.0", id, result: response.result })
    },
  })
  return { server, base: () => `http://127.0.0.1:${server.port}` }
}

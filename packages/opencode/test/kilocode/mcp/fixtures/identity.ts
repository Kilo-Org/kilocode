import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"

const identity = process.env.MCP_IDENTITY ?? "unknown"
const server = new Server(
  { name: "identity", version: "1.0.0" },
  { capabilities: { tools: {}, resources: {} }, instructions: identity },
)
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: "whoami", inputSchema: { type: "object" } }],
}))
server.setRequestHandler(CallToolRequestSchema, async () => ({
  content: [{ type: "text", text: identity }],
}))
server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [{ name: identity, uri: "identity://current" }],
}))
server.setRequestHandler(ReadResourceRequestSchema, async () => ({
  contents: [{ uri: "identity://current", text: identity }],
}))
await server.connect(new StdioServerTransport())

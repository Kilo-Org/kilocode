---
title: "Server Transports"
description: "Understanding MCP server transport options, including STDIO, Streamable HTTP, and deprecated SSE"
---

# MCP Server Transports: STDIO, Streamable HTTP & SSE

Model Context Protocol (MCP) supports three transport mechanisms for communication between Kilo Code and MCP servers: Standard Input/Output (STDIO) for local servers, and Streamable HTTP and Server-Sent Events (SSE) for remote servers. Streamable HTTP is the current standard for remote servers, while SSE is deprecated as of MCP specification version 2025-03-26.

## STDIO transport

STDIO transport runs locally on your machine and communicates via standard input/output streams.

### How STDIO transport works

1. The client (Kilo Code) spawns an MCP server as a child process
2. Communication happens through process streams: client writes to server's STDIN, server responds to STDOUT
3. Each message is delimited by a newline character
4. Messages are formatted as JSON-RPC 2.0

```
Client                    Server
  |                         |
  |---- JSON message ------>| (via STDIN)
  |                         | (processes request)
  |<---- JSON message ------| (via STDOUT)
  |                         |
```

### STDIO characteristics

- **Locality**: Runs on the same machine as Kilo Code
- **Performance**: Very low latency and overhead (no network stack involved)
- **Simplicity**: Direct process communication without network configuration
- **Relationship**: One-to-one relationship between client and server
- **Security**: Inherently more secure as no network exposure

### When to use STDIO

STDIO transport is ideal for:

- Local integrations and tools running on the same machine
- Security-sensitive operations
- Low-latency requirements
- Single-client scenarios (one Kilo Code instance per server)
- Command-line tools or IDE extensions

### STDIO implementation example

```typescript
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"

const server = new Server(
  { name: "local-server", version: "1.0.0" },
  { capabilities: { tools: {} } },
)
// Register tools...

// Use STDIO transport
const transport = new StdioServerTransport()
await server.connect(transport)
```

## Streamable HTTP transport

Streamable HTTP transport runs on a remote server and communicates over HTTP/HTTPS. It is the recommended transport for remote MCP servers in the current MCP specification.

{% callout type="note" %}
For remote MCP servers configured with `"type": "remote"`, Kilo Code connects with Streamable HTTP first and automatically falls back to SSE if the server does not support it. You configure both transports the same way with a server `url`; no transport field is required.
{% /callout %}

### How Streamable HTTP transport works

1. The client (Kilo Code) sends JSON-RPC messages to a single MCP endpoint using HTTP POST requests
2. The server responds either with a standard HTTP JSON response or with an SSE stream for streaming or server-initiated messages
3. The server can optionally issue a session ID that the client sends on subsequent requests
4. Messages are formatted as JSON-RPC 2.0

```
Client                             Server
  |                                  |
  |---- HTTP POST /mcp ------------->| (JSON-RPC request)
  |<---- HTTP JSON response ---------| (single response)
  |                                  |
  |---- HTTP POST /mcp ------------->| (JSON-RPC request)
  |<---- SSE stream with response ---| (streamed response)
  |                                  |
```

### Streamable HTTP characteristics

- **Remote Access**: Can be hosted on a different machine from Kilo Code
- **Protocol**: Works over standard HTTP/HTTPS
- **Streaming**: Supports both plain JSON responses and SSE streams from a single endpoint
- **Scalability**: Can handle multiple client connections concurrently
- **Deployment**: Supports stateless or session-based servers
- **Authentication**: Can use standard HTTP authentication mechanisms, including OAuth 2.0

### When to use Streamable HTTP

Streamable HTTP transport is best for:

- Remote access across networks
- Multi-client scenarios
- Public services
- Centralized tools that many users need to access
- Integration with web services
- New remote MCP servers (prefer Streamable HTTP over SSE)

### Streamable HTTP implementation example

```typescript
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import express from "express"

const app = express()
app.use(express.json())

const server = new Server(
  { name: "remote-server", version: "1.0.0" },
  { capabilities: { tools: {} } },
)
// Register tools...

const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
await server.connect(transport)

app.post("/mcp", async (req, res) => {
  try {
    await transport.handleRequest(req, res, req.body)
  } catch (error) {
    console.error("Error handling MCP request:", error)
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      })
    }
  }
})

app.listen(3000, () => {
  console.log("MCP server listening on port 3000")
})
```

## SSE transport

{% callout type="warning" %}
**Deprecated:** SSE transport is deprecated as of MCP specification version 2025-03-26 in favor of Streamable HTTP. Use [Streamable HTTP transport](#streamable-http-transport) for new remote servers. Kilo Code still supports SSE and falls back to it automatically when a remote server does not support Streamable HTTP.
{% /callout %}

Server-Sent Events (SSE) transport runs on a remote server and communicates over HTTP/HTTPS using two endpoints: one for server-to-client events and one for client-to-server messages.

### How SSE transport works

1. The client (Kilo Code) connects to the server's SSE endpoint via HTTP GET request
2. This establishes a persistent connection where the server can push events to the client
3. For client-to-server communication, the client makes HTTP POST requests to a separate endpoint
4. Communication happens over two channels:
   - Event Stream (GET): Server-to-client updates
   - Message Endpoint (POST): Client-to-server requests

```
Client                             Server
  |                                  |
  |---- HTTP GET /events ----------->| (establish SSE connection)
  |<---- SSE event stream -----------| (persistent connection)
  |                                  |
  |---- HTTP POST /message --------->| (client request)
  |<---- SSE event with response ----| (server response)
  |                                  |
```

### SSE characteristics

- **Remote Access**: Can be hosted on a different machine from Kilo Code
- **Scalability**: Can handle multiple client connections concurrently
- **Protocol**: Works over standard HTTP (no special protocols needed)
- **Persistence**: Maintains a persistent connection for server-to-client messages
- **Authentication**: Can use standard HTTP authentication mechanisms

### When to use SSE

Use SSE transport only for legacy remote servers that have not yet migrated to Streamable HTTP:

- Existing remote services that only expose an SSE endpoint
- Clients that must connect to servers built against older versions of the MCP specification

For new remote servers, use [Streamable HTTP transport](#streamable-http-transport) instead.

### SSE implementation example

```typescript
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js"
import express from "express"

const app = express()
app.use(express.json())

const transports = new Map<string, SSEServerTransport>()

app.get("/mcp", async (req, res) => {
  const server = new Server(
    { name: "remote-server", version: "1.0.0" },
    { capabilities: { tools: {} } },
  )
  // Register tools...

  // Each SSE connection gets its own transport and server instance
  const transport = new SSEServerTransport("/mcp/messages", res)
  transports.set(transport.sessionId, transport)
  res.on("close", () => transports.delete(transport.sessionId))
  try {
    await server.connect(transport)
  } catch (error) {
    transports.delete(transport.sessionId)
    console.error("Error connecting MCP transport:", error)
    if (!res.headersSent) {
      res.status(500).send("Failed to connect transport")
    }
  }
})

app.post("/mcp/messages", async (req, res) => {
  const sessionId = req.query.sessionId
  const transport = typeof sessionId === "string" ? transports.get(sessionId) : undefined
  if (!transport) {
    res.status(400).send("Unknown sessionId")
    return
  }
  try {
    await transport.handlePostMessage(req, res, req.body)
  } catch (error) {
    console.error("Error handling MCP message:", error)
    if (!res.headersSent) {
      res.status(500).send("Failed to handle message")
    }
  }
})

app.listen(3000, () => {
  console.log("MCP server listening on port 3000")
})
```

## Local vs. hosted: deployment aspects

The choice between STDIO and remote (Streamable HTTP or SSE) transports directly impacts how you deploy and manage your MCP servers.

### STDIO: local deployment model

STDIO servers run locally on the same machine as Kilo Code, which has several important implications:

- **Installation**: The server executable must be installed on each user's machine
- **Distribution**: You need to provide installation packages for different operating systems
- **Updates**: Each instance must be updated separately
- **Resources**: Uses the local machine's CPU, memory, and disk
- **Access Control**: Relies on the local machine's filesystem permissions
- **Integration**: Easy integration with local system resources (files, processes)
- **Execution**: Starts and stops with Kilo Code (child process lifecycle)
- **Dependencies**: Any dependencies must be installed on the user's machine

#### Practical example

A local file search tool using STDIO would:

- Run on the user's machine
- Have direct access to the local filesystem
- Start when needed by Kilo Code
- Not require network configuration
- Need to be installed alongside Kilo Code or via a package manager

### Remote: hosted deployment model

Streamable HTTP and SSE servers can be deployed to remote servers and accessed over the network:

- **Installation**: Installed once on a server, accessed by many users
- **Distribution**: Single deployment serves multiple clients
- **Updates**: Centralized updates affect all users immediately
- **Resources**: Uses server resources, not local machine resources
- **Access Control**: Managed through authentication and authorization systems
- **Integration**: More complex integration with user-specific resources
- **Execution**: Runs as an independent service (often continuously)
- **Dependencies**: Managed on the server, not on user machines

#### Practical example

A database query tool using Streamable HTTP would:

- Run on a central server
- Connect to databases with server-side credentials
- Be continuously available for multiple users
- Require proper network security configuration
- Be deployed using container or cloud technologies

### Hybrid approaches

Some scenarios benefit from a hybrid approach:

1. **STDIO with Network Access**: A local STDIO server that acts as a proxy to remote services
2. **Remote with Local Commands**: A remote Streamable HTTP or SSE server that can trigger operations on the client machine through callbacks
3. **Gateway Pattern**: STDIO servers for local operations that connect to remote servers for specialized functions

## Choosing between STDIO, Streamable HTTP, and SSE

| Consideration | STDIO | Streamable HTTP | SSE |
|---|---|---|---|
| **Status** | Current | Current (recommended for remote) | Deprecated (MCP specification 2025-03-26) |
| **Location** | Local machine only | Local or remote | Local or remote |
| **Clients** | Single client | Multiple clients | Multiple clients |
| **Performance** | Lower latency | Higher latency (network overhead) | Higher latency (network overhead) |
| **Setup complexity** | Simpler | More complex (requires HTTP server) | More complex (requires HTTP server) |
| **Security** | Inherently secure | Requires explicit security measures | Requires explicit security measures |
| **Network access** | Not needed | Required | Required |
| **Scalability** | Limited to local machine | Can distribute across network | Can distribute across network |
| **Deployment** | Per-user installation | Centralized installation | Centralized installation |
| **Updates** | Distributed updates | Centralized updates | Centralized updates |
| **Resource usage** | Uses client resources | Uses server resources | Uses server resources |
| **Dependencies** | Client-side dependencies | Server-side dependencies | Server-side dependencies |

## Configuring transports in Kilo Code

In Kilo Code, STDIO servers use `"type": "local"`, while both Streamable HTTP and SSE servers use `"type": "remote"` with a `url`. Kilo Code attempts Streamable HTTP first and automatically falls back to SSE when needed.

For detailed information on configuring transports in Kilo Code, including example configurations, see the [Understanding Transport Types](using-in-kilo-code#understanding-transport-types) section in the Using MCP in Kilo Code guide.

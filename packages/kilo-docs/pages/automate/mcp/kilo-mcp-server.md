---
title: "Hosted Kilo MCP Server"
description: "Connect to the hosted Kilo MCP server to search and invoke catalog tools"
---

# Hosted Kilo MCP Server

The hosted Kilo MCP server exposes the Kilo tool catalog to any MCP client. It runs at `https://mcp.kiloapps.io/mcp` and speaks Streamable HTTP as a POST-only JSON-RPC MCP endpoint: send JSON-RPC requests with `POST`, and do not expect a standalone `GET` or `DELETE` session endpoint.

## Connect

Point an MCP client at the hosted endpoint and authenticate with OAuth. For example, in `kilo.jsonc`:

```json
{
  "mcp": {
    "kilo": {
      "type": "remote",
      "url": "https://mcp.kiloapps.io/mcp"
    }
  }
}
```

To scope requests to an organization, send the optional `x-kilocode-organizationid` header with the organization ID.

### OAuth scopes

Request only the scopes your client needs:

| Scope | Access |
|---|---|
| `kilo-mcp:catalog.read` | Search the catalog and read tool metadata. |
| `kilo-mcp:catalog.invoke` | Call catalog tools. |
| `kilo-mcp:cloud-agent.pending-interactions.read` | Read pending Cloud Agent interactions. |

## Discovery endpoints

The hosted server publishes public, unauthenticated metadata so clients and agents can discover its capabilities without credentials:

| Endpoint | Media type | Description |
|---|---|---|
| `GET https://mcp.kiloapps.io/mcp/server-card` | `application/mcp-server-card+json` | SEP-2127 Server Card describing the hosted MCP server. |
| `GET https://mcp.kiloapps.io/.well-known/ai-catalog.json` | `application/ai-catalog+json` | AI Catalog pointing at the hosted Server Card. The same catalog is also served by `app.kilo.ai`. |
| `GET https://mcp.kiloapps.io/.well-known/oauth-protected-resource/mcp` | `application/json` | RFC 9728 OAuth protected-resource metadata for `https://mcp.kiloapps.io/mcp`. |

## Catalog tools

The server exposes a small set of tools for working with the Kilo catalog:

- **`search`** — Search the catalog for tools matching a query. Clients that prefix tool names expose it as `kilo_search`.
- **`call`** — Invoke a catalog tool by name with validated input. Clients that prefix tool names expose it as `kilo_call`.
- **`send_feedback`** — Optional tool for submitting feedback about the server or a tool.
- **`call_protected`** and **`submit_otp`** — Admin-only tools for protected calls and OTP submission.

Catalog entries declare a `kind` of `query` or `mutation`. Queries read data and are safe to retry; mutations change state and should be invoked deliberately.

### Search before call

Use `search` to find a tool and inspect its input schema before calling it with `call`:

1. Call `search` with a natural-language or keyword query.
2. Review the returned tool name, `kind`, and input schema.
3. Call `call` with the selected tool name and arguments that match its schema.

The server validates arguments against the tool's input schema before invocation. Invalid input returns a validation error instead of running the tool, so check the schema whenever a call is rejected.

{% callout type="note" %}
Mutation tools can change remote state. Confirm the tool's `kind` and intended effect before invoking it, and request `kilo-mcp:catalog.invoke` only for clients that need to call tools.
{% /callout %}

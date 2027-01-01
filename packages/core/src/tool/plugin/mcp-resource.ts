export * as McpResourceTools from "./mcp-resource.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect, Schema } from "effect"
import { KiloMcpPolicy } from "../../kilocode/tool/mcp-policy.js" // kilocode_change - managed MCP policy provenance
import { Mcp } from "../../mcp/index.js"
import { Permission } from "../../permission.js"
import { ReadToolFileSystem } from "../read-filesystem.js"

export const Plugin = {
  id: "opencode.tools.mcp-resources",
  effect: Effect.fn("McpResourceTools.Plugin")(function* (ctx: Context) {
    const mcp = yield* Mcp.Service
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) => {
        editor.add({
          name: "list_mcp_resources",
          options: { namespace: "opencode", codemode: { idempotent: true } },
          description:
            "List documents, records, and other data exposed by MCP servers. Use this when the user refers to something that is not a local file, such as a URI with a custom scheme, then load a match with read_mcp_resource. Each entry names the server to read it from. Templates are resources addressed by a parameter such as a record ID; fill in the uriTemplate placeholders before reading.",
          input: Schema.Struct({
            server: Schema.optionalKey(
              Schema.String.annotate({ description: "MCP server name as configured. Omit to list every server." }),
            ),
          }),
          output: Schema.Struct({
            resources: Schema.Array(Mcp.Resource),
            templates: Schema.Array(Mcp.ResourceTemplate),
          }),
          execute: (input, context) =>
            Effect.gen(function* () {
              // Listing every server checks each server name so per-server rules still apply.
              // kilocode_change start - managed MCP policy provenance
              const listServers = () =>
                input.server === undefined
                  ? mcp.servers().pipe(Effect.map((items) => items.map((server) => server.name)))
                  : Effect.succeed([input.server])
              const servers = yield* listServers()
              const checked = yield* Effect.forEach(servers, (server) => mcp.origin(server))
              const origins = checked.map((origin) => KiloMcpPolicy.policyOrigin(origin))
              // kilocode_change end
              yield* permission.assert({
                action: "opencode_list_mcp_resources",
                resources: servers,
                save: servers,
                // kilocode_change start - managed MCP policy provenance
                metadata: { origins },
                // kilocode_change end
                ...Permission.invocation(context),
              })
              // kilocode_change start - managed MCP policy provenance: recheck before execution
              const currentServers = yield* listServers()
              const current = yield* Effect.forEach(currentServers, (server) => mcp.origin(server))
              if (
                currentServers.length !== servers.length ||
                currentServers.some((server, index) => server !== servers[index]) ||
                current.some((origin, index) => {
                  const before = checked[index]
                  return before !== undefined && KiloMcpPolicy.changed(before, origin)
                })
              )
                return yield* new ToolFailure({ message: "MCP servers changed before execution" })
              // kilocode_change end
              // kilocode_change start - managed MCP policy provenance: filter catalog to the checked server set
              if (input.server === undefined) {
                const catalog = yield* mcp.resourceCatalog()
                return {
                  output: {
                    resources: catalog.resources.filter((resource) => servers.includes(resource.server)),
                    templates: catalog.templates.filter((template) => servers.includes(template.server)),
                  },
                }
              }
              // kilocode_change end
              return { output: yield* mcp.resources({ server: input.server }) }
            }).pipe(Effect.mapError((error) => new ToolFailure({ message: error.message, error }))),
        })
        editor.add({
          name: "read_mcp_resource",
          options: { namespace: "opencode", codemode: { idempotent: true } },
          description:
            "Read one MCP resource by server and URI. Not for local files. Always return the full contents rather than slicing or filtering them; oversized output is truncated automatically and the full content is saved to a file you can read. Images and PDFs are shown to you directly.",
          input: Schema.Struct({
            server: Schema.String.annotate({
              description: "The server field of the discovered resource.",
            }),
            uri: Schema.String.annotate({
              description: "Exact resource URI from discovery, an expanded uriTemplate, or the user.",
            }),
          }),
          output: Mcp.ResourceContent,
          execute: (input, context) =>
            Effect.gen(function* () {
              const origin = yield* mcp.origin(input.server) // kilocode_change - trusted MCP provenance
              yield* permission.assert({
                action: "opencode_read_mcp_resource",
                resources: [`${input.server}:${input.uri}`],
                save: [`${input.server}:*`],
                // kilocode_change start - managed MCP policy provenance
                metadata: {
                  server: input.server,
                  uri: input.uri,
                  origins: [KiloMcpPolicy.policyOrigin(origin)],
                },
                // kilocode_change end
                ...Permission.invocation(context),
              })
              // kilocode_change start - managed MCP policy provenance: recheck before execution
              const current = yield* mcp.origin(input.server)
              if (KiloMcpPolicy.changed(origin, current))
                return yield* new ToolFailure({
                  message: `MCP server "${input.server}" changed before execution`,
                })
              // kilocode_change end
              const resource = yield* mcp.readResource(input)
              if (!resource)
                return yield* new ToolFailure({
                  message: `MCP server "${input.server}" is not connected or does not expose resources`,
                })
              return {
                output: resource,
                content: resource.contents.flatMap((part) =>
                  part.type === "blob" &&
                  part.mimeType !== undefined &&
                  ReadToolFileSystem.MEDIA_MIMES.has(part.mimeType)
                    ? [{ type: "file" as const, uri: `data:${part.mimeType};base64,${part.blob}`, mime: part.mimeType }]
                    : [],
                ),
              }
            }).pipe(
              Effect.mapError((error) =>
                error instanceof ToolFailure
                  ? error
                  : new ToolFailure({
                      message: `Unable to read MCP resource ${input.server}:${input.uri}: ${error.message}`,
                      error,
                    }),
              ),
            ),
        })
      })
      .pipe(Effect.orDie)
  }),
}

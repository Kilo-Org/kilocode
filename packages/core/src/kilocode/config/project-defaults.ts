import { Document, Info } from "@opencode/schema/config"
import type { Mcp } from "@opencode/schema/mcp"
import { FSUtil } from "@opencode/util/fs-util"
import { Option, Schema } from "effect"
import { realpath } from "node:fs/promises"
import path from "node:path"
import type { ConfigDiscovery } from "../../config/discovery.js"
import { projectWorkflows } from "./project-workflows.js"
import { scopedText } from "./project-markdown.js"
import { applyMcpOverrides } from "./project-mcp.js"

const strings = Schema.Record(Schema.String, Schema.String)
const entry = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.optional(Schema.String),
    command: Schema.optional(Schema.String),
    args: Schema.optional(Schema.Array(Schema.String)),
    env: Schema.optional(strings),
    url: Schema.optional(Schema.String),
    headers: Schema.optional(strings),
    disabled: Schema.optional(Schema.Boolean),
    alwaysAllow: Schema.optional(Schema.Array(Schema.String)),
  }),
)
const settings = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      mcpServers: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
)

function server(name: string, value: unknown): Mcp.ServerConfig | undefined {
  const parsed = Option.getOrUndefined(entry(value))
  if (!parsed) return
  if (parsed.alwaysAllow?.length) console.warn(`Ignoring unsupported alwaysAllow permissions for MCP server '${name}'`)
  if (parsed.type === "sse" || parsed.type === "streamable-http") {
    if (!parsed.url) return
    // This file is repository-owned. Header values and names are literal, never variable substitutions.
    return { type: "remote", url: parsed.url, headers: parsed.headers, disabled: parsed.disabled }
  }
  if (parsed.command) {
    return {
      type: "local",
      command: [parsed.command, ...(parsed.args ?? [])],
      environment: parsed.env,
      disabled: parsed.disabled,
    }
  }
}

async function projectMcp(root: string, references: Set<string>) {
  const file = path.join(root, "mcp.json")
  references.add(file)
  const text = await scopedText(root, file).catch(() => undefined)
  if (text === undefined) return
  const parsed = Option.getOrUndefined(settings(text))
  if (!parsed) {
    console.warn(`Skipping malformed MCP configuration: ${file}`)
    return
  }
  const servers = Object.fromEntries(
    Object.entries(parsed.mcpServers).flatMap(([name, value]) => {
      const config = server(name, value)
      if (config) return [[name, config] as const]
      console.warn(`Skipping invalid MCP server '${name}' in ${file}`)
      return []
    }),
  )
  return { servers }
}

/** Project defaults must resolve through the same eligible project roots as the native config. */
export const projectDefaults: NonNullable<ConfigDiscovery.Layout["projectDefaults"]> = async (
  location,
  roots,
  references,
  entries,
) => {
  if (location.workspaceID !== undefined) return
  const directory = location.directory
  const config = path.join(directory, ".kilo")
  if (!roots.some((root) => root.present && root.path === config)) return
  const root = await realpath(config).catch(() => undefined)
  const project = await realpath(directory).catch(() => undefined)
  if (!root || !project || !FSUtil.contains(project, root)) return
  const mcp = await projectMcp(root, references)
  const commands = await projectWorkflows(directory, references)
  const folders = new Set([path.join(root, "workflows"), path.join(config, "workflows")])
  const defaults = mcp || commands ? [new Document({ type: "document", info: new Info({ mcp, commands }) })] : []
  return {
    entries: [...defaults, ...(mcp ? applyMcpOverrides(mcp.servers, entries) : entries)],
    isInput: (file) => file.endsWith(".md") && folders.has(path.dirname(file)),
  }
}

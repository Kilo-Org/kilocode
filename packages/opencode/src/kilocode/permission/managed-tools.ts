import { realpath } from "node:fs/promises"
import path from "node:path"
import type { PolicyTool } from "@kilocode/kilo-gateway/permission-policy"
import { Flag } from "@opencode-ai/core/flag/flag"
import { FSUtil } from "@opencode-ai/core/fs-util"
import type { InstanceContext } from "@/project/instance-context"
import { pattern } from "../mcp/tool-id"
import { isBuiltin } from "../sandbox/network"
import { ConfigProtection } from "./config-paths"

type Source = "plugin" | "project"
// Registry projections retain the executor, not the definition object. Neither names nor plugin fields prove origin.
const sources = new WeakMap<object, Source>()
const endpoints = new WeakMap<object, string>()

export async function project(ctx: Pick<InstanceContext, "directory" | "worktree">, file: string) {
  const root = ctx.worktree === "/" ? ctx.directory : ctx.worktree
  const dir = path.dirname(path.dirname(file))
  if (Flag.KILO_DISABLE_PROJECT_CONFIG || ConfigProtection.isAbsolute(file)) return undefined
  if (![".kilo", ".kilocode"].includes(path.basename(dir))) return undefined
  if (!FSUtil.contains(root, dir) || !FSUtil.contains(path.dirname(dir), ctx.directory)) return undefined
  const [base, target] = await Promise.all([root, file].map((value) => realpath(value).catch(() => undefined)))
  return base && target && FSUtil.contains(base, target) ? ("project" as const) : undefined
}

export function register(execute: object, source?: Source) {
  if (source) sources.set(execute, source)
}

export function registered(tool: { id: string; execute: object }): readonly PolicyTool[] | "script" | undefined {
  if (isBuiltin(tool)) return tool.id === "execute" ? "script" : undefined
  return [{ kind: "custom", key: tool.id, source: sources.get(tool.execute) }]
}

// Bind the configured URL to the client that actually connected, including runtime additions and OAuth.
export function remote(client: object, url: string) {
  endpoints.set(client, url)
}

export function mcp(key: string, client: object): PolicyTool {
  return { kind: "mcp", key, url: endpoints.get(client) }
}

export function resource(server: string, client: object) {
  return mcp(pattern(server), client)
}

export function resources<T extends object>(clients: Record<string, T>, servers: string[]) {
  const targets = new Map<string, T>()
  const origins = servers.map((server) => {
    const client = clients[server]
    if (!client) throw new Error("MCP resource server disconnected before authorization")
    targets.set(server, client)
    return resource(server, client)
  })
  return { targets, origins }
}

export function connected<T extends object>(clients: Record<string, T>, targets?: ReadonlyMap<string, T>) {
  if (!targets) return Object.entries(clients)
  for (const [name, client] of targets) {
    if (clients[name] !== client) throw new Error("MCP resource server changed before execution")
  }
  return Array.from(targets)
}

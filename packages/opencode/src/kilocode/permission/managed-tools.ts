import { realpath } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import type { Hooks } from "@kilocode/plugin"
import type { PolicyTool } from "@kilocode/kilo-gateway/permission-policy"
import { Flag } from "@opencode-ai/core/flag/flag"
import { FSUtil } from "@opencode-ai/core/fs-util"
import type { InstanceContext } from "@/project/instance-context"
import type { ConfigPlugin } from "@/config/plugin"
import type { PluginLoader } from "@/plugin/loader"
import { pattern } from "../mcp/tool-id"
import { primaryWorktree } from "../primary-worktree"
import { isBuiltin } from "../sandbox/network"
import { ConfigProtection } from "./config-paths"

type Source = "plugin" | "project"
// Registry projections retain the executor, not the definition object. Neither names nor plugin fields prove origin.
const sources = new WeakMap<object, Source>()
const endpoints = new WeakMap<object, string>()
// A cached plugin may return the same hook in two instances. Keep origins on the instance's own list.
const plugins = new WeakMap<Hooks[], Map<Hooks, { entry: string; origin: ConfigPlugin.Origin }>>()

export async function load(
  hooks: Hooks[],
  item: Pick<PluginLoader.Loaded, "source" | "entry"> & { origin: ConfigPlugin.Origin },
  apply: () => Promise<void>,
) {
  if (item.source !== "file") return apply()
  const start = hooks.length
  try {
    await apply()
  } finally {
    // A legacy module can register several hooks before a later export fails.
    const files = plugins.get(hooks) ?? new Map()
    for (const hook of hooks.slice(start)) files.set(hook, { entry: item.entry, origin: item.origin })
    plugins.set(hooks, files)
  }
}

type Context = Pick<InstanceContext, "directory" | "worktree"> & { primary?: string }

export const context = Effect.fnUntraced(function* (ctx: InstanceContext, hooks: Hooks[], matches: string[]) {
  if (ctx.worktree === "/" || Flag.KILO_DISABLE_PROJECT_CONFIG || (!matches.length && !plugins.has(hooks))) return ctx
  const primary = yield* primaryWorktree(ctx.worktree)
  return { directory: ctx.directory, worktree: ctx.worktree, primary }
})

async function physical(file: string) {
  return realpath(file).catch(() => undefined)
}

export async function plugin(ctx: Context, hooks: Hooks[], hook: Hooks): Promise<Source | undefined> {
  const item = plugins.get(hooks)?.get(hook)
  if (!item) return "plugin" // Installed packages and internal plugins.
  const file = item.entry.startsWith("file:") ? fileURLToPath(item.entry) : item.entry
  const target = path.isAbsolute(file) ? await physical(file) : undefined
  if (!target) return undefined
  const root = ctx.worktree === "/" ? ctx.directory : ctx.worktree
  for (const dir of new Set([root, ctx.primary])) {
    const base = dir && (await physical(dir))
    if (!base || !FSUtil.contains(base, target)) continue
    if (Flag.KILO_DISABLE_PROJECT_CONFIG || ConfigProtection.isAbsolute(file)) break
    return "project"
  }
  // A local declaration pointing outside the checkout does not establish either source.
  if (
    item.origin.scope === "global" ||
    item.origin.source === "KILO_CONFIG_CONTENT" ||
    item.origin.source === "KILO_CONFIG_CONTENT_FILE"
  )
    return "plugin"
  return undefined
}

export async function project(ctx: Context, file: string) {
  const active = ctx.worktree === "/" ? ctx.directory : ctx.worktree
  const dir = path.dirname(path.dirname(file))
  if (Flag.KILO_DISABLE_PROJECT_CONFIG || ConfigProtection.isAbsolute(file)) return undefined
  if (![".kilo", ".kilocode"].includes(path.basename(dir))) return undefined
  // Config discovers primary fallbacks along the same ancestor chain as the active linked checkout.
  const root = FSUtil.contains(active, dir) ? active : ctx.primary
  if (!root || !FSUtil.contains(root, dir)) return undefined
  const cwd = path.resolve(root, path.relative(active, ctx.directory))
  if (!FSUtil.contains(path.dirname(dir), cwd)) return undefined
  const [base, target] = await Promise.all([physical(root), physical(file)])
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

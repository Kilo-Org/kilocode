import { Document, Info, type Entry } from "@opencode/schema/config"
import type { Mcp } from "@opencode/schema/mcp"
import { isRecord } from "@opencode/util/record"
import { isDeepStrictEqual } from "node:util"

// An enabled-only config fragment is not a complete server. Keep it with its decoded document
// until all layers and the repository's server definitions are available.
const layers = new WeakMap<object, Map<string, boolean | "merge">>()

export function withMcpOverrides<T extends Info>(input: unknown, document: T | undefined) {
  if (!document || !isRecord(input)) return document
  const inherited = layers.get(input)
  if (inherited) layers.set(document, inherited)
  if (!isRecord(input.mcp)) return document
  const changes = new Map<string, boolean | "merge">()
  const canonical = input.mcp.servers
  for (const [name, server] of Object.entries(input.mcp)) {
    if (!isRecord(server) || (isRecord(canonical) && Object.hasOwn(canonical, name))) continue
    if (server.type === "local" || server.type === "remote") changes.set(name, "merge")
    if (!("type" in server) && typeof server.enabled === "boolean") changes.set(name, server.enabled)
  }
  if (changes.size) layers.set(document, changes)
  return document
}

/** A different command or endpoint must not inherit credentials from the server it replaces. */
function merge(base: Mcp.ServerConfig, next: Mcp.ServerConfig): Mcp.ServerConfig {
  const shared = { disabled: next.disabled ?? base.disabled, timeout: next.timeout ?? base.timeout }
  if (
    next.type === "local" &&
    base.type === "local" &&
    isDeepStrictEqual(next.command, base.command) &&
    next.cwd === base.cwd
  )
    return { ...base, ...next, ...shared, environment: { ...base.environment, ...next.environment } }
  if (next.type === "remote" && base.type === "remote" && base.url === next.url)
    return {
      ...base,
      ...next,
      ...shared,
      headers: { ...base.headers, ...next.headers },
      oauth: next.oauth ?? base.oauth,
    }
  return { ...next, ...shared }
}

/** Reconstruct overrides for servers whose base definition came from the repository. */
export function applyMcpOverrides(defaults: Record<string, Mcp.ServerConfig>, entries: readonly Entry[]) {
  const active = new Map(Object.entries(defaults))
  return entries.flatMap<Entry>((entry) => {
    if (entry.type !== "document") return [entry]
    const overrides = new Map<string, Mcp.ServerConfig>()
    const changes = layers.get(entry.info)
    for (const [name, server] of Object.entries(entry.info.mcp?.servers ?? {})) {
      const current = active.get(name)
      if (!current) continue
      const next = changes?.get(name) === "merge" ? merge(current, server) : server
      if (next !== server) overrides.set(name, next)
      active.set(name, next)
    }
    for (const [name, enabled] of changes ?? []) {
      const current = active.get(name)
      if (!current || enabled === "merge") continue
      const next = { ...current, disabled: !enabled }
      overrides.set(name, next)
      active.set(name, next)
    }
    if (!overrides.size) return [entry]
    const info = new Info({ mcp: { servers: Object.fromEntries(overrides) } })
    return [entry, new Document({ type: "document", info })]
  })
}

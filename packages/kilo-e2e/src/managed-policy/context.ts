export const MANAGED_POLICY_CONTEXT_TOKENS = {
  base: "$BASE",
  catalogUrl: "$MCP_CATALOG_URL",
  otherUrl: "$MCP_OTHER_URL",
} as const

export const MANAGED_POLICY_TOKENS = {
  ...MANAGED_POLICY_CONTEXT_TOKENS,
  workspace: "$WS",
  root: "$ROOT",
} as const

export type ManagedPolicyContext = {
  base: string
  catalogUrl: string
  otherUrl: string
  workspace?: string
  root?: string
}

export function resolveManagedPolicyContext<T>(value: T, context: ManagedPolicyContext): T {
  const pairs: Array<[string, string]> = [
    ["$MCP_CATALOG_URL", context.catalogUrl],
    ["$MCP_OTHER_URL", context.otherUrl],
    ["$BASE", context.base],
  ]
  if (context.workspace) pairs.push(["$WS", context.workspace])
  if (context.root) pairs.push(["$ROOT", context.root])
  return replaceTokens(value, new Map(pairs)) as T
}

const tokenPattern = /\$MCP_CATALOG_URL|\$MCP_OTHER_URL|\$BASE|\$WS|\$ROOT/g

function replaceTokens(value: unknown, replacements: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") {
    return value.replace(tokenPattern, (token) => replacements.get(token) ?? token)
  }
  if (Array.isArray(value)) return value.map((entry) => replaceTokens(entry, replacements))
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, replaceTokens(entry, replacements)]))
  }
  return value
}

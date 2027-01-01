export * as KiloMcpPolicy from "./mcp-policy.js"

export interface Origin {
  readonly pattern: string
  readonly url?: string
  readonly token?: string
}

export function policyOrigin(origin: Origin, key = origin.pattern) {
  return { kind: "mcp" as const, key, ...(origin.url === undefined ? {} : { url: origin.url }) }
}

export function changed(before: Origin, after: Origin) {
  return before.pattern !== after.pattern || before.url !== after.url || before.token !== after.token
}

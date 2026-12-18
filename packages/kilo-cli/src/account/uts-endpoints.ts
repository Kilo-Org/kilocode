import { z } from "zod"

export class AccountError extends Error {}

const locations = {
  production: {
    issuer: "https://uts.kiloapps.io",
    profile: "https://app.kilo.ai/api/profile",
    api: "https://api.kilo.ai",
    gateway: "https://ai-gateway.kilo.ai/api/v1",
  },
  staging: {
    issuer: "https://uts-staging.kiloapps.io",
    profile: "https://staging-app.kilo.ai/api/profile",
    api: "https://staging-app.kilo.ai",
    gateway: "https://staging-ai-gateway.kilo.ai/api/v1",
  },
} as const

export const EnvironmentSchema = z.enum(["production", "staging", "development"])
export type Environment = z.infer<typeof EnvironmentSchema>

export function environment(input: string | undefined): Environment {
  const parsed = EnvironmentSchema.safeParse(input ?? "production")
  if (!parsed.success) throw new AccountError("Invalid KILO_CLI_UTS_ENVIRONMENT")
  return parsed.data
}

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"]

/** Parses a loopback-only development endpoint, rejecting whitespace, controls, userinfo, query, and fragments. */
export function parseLoopbackEndpoint(value: string, message: string): URL {
  const invalid = (): never => {
    throw new AccountError(message)
  }
  if (value !== value.trim() || /[\x00-\x1f\x7f]/.test(value)) invalid()
  const url = URL.parse(value)
  if (url === null) return invalid()
  if (url.protocol !== "http:" || !LOOPBACK_HOSTS.includes(url.hostname)) invalid()
  if (url.username || url.password || url.search || url.hash) invalid()
  return url
}

/**
 * The development endpoints are loopback-only and may be moved to private ports by the owner of the process, so a
 * test fixture never has to claim a port a normal local stack uses. Production and staging stay pinned.
 */
function development(source: Readonly<Record<string, string | undefined>> = process.env) {
  const loopback = (value: string | undefined, fallback: string, kind: "issuer" | "profile" | "gateway") => {
    if (value === undefined) return fallback
    const url = parseLoopbackEndpoint(value, "Invalid development endpoint override")
    const pathname = url.pathname.replace(/\/+$/, "")
    if (kind === "issuer" && pathname !== "") throw new AccountError("Invalid development endpoint override")
    if (kind === "gateway" && pathname !== "/api/v1" && !pathname.startsWith("/api/v1/"))
      throw new AccountError("Invalid development endpoint override")
    return url.origin + pathname
  }
  return {
    issuer: loopback(source.KILO_CLI_UTS_DEV_ISSUER, "http://localhost:8800", "issuer"),
    profile: loopback(source.KILO_CLI_UTS_DEV_PROFILE, "http://localhost:3000/api/profile", "profile"),
    api: loopback(source.KILO_API_URL, "http://localhost:3000", "issuer"),
    gateway: loopback(source.KILO_CLI_UTS_DEV_GATEWAY, "http://localhost:3010/api/v1", "gateway"),
  }
}

export function location(env: Environment, source?: Readonly<Record<string, string | undefined>>) {
  return env === "development" ? development(source) : locations[env]
}

export function gatewayBaseURL(env: Environment, source?: Readonly<Record<string, string | undefined>>): string {
  return location(env, source).gateway
}

export function managedGatewayBase(env: Environment, source?: Readonly<Record<string, string | undefined>>): string {
  return gatewayBaseURL(env, source)
}

/** The Kilo API REST origin the managed bearer may target for account operations. */
export function managedApiBase(env: Environment, source?: Readonly<Record<string, string | undefined>>): string {
  return new URL(location(env, source).api).origin
}

/** The public auto-routing Worker origin a managed bearer may target. Staging has no receiver. */
export function managedAutoRoutingBase(
  env: Environment,
  source: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  if (env === "staging") return undefined
  // Production stays pinned: an inherited override must never redirect a production bearer.
  if (env === "production") return "https://auto-routing.kiloapps.io"
  const configured = source.KILO_AUTO_ROUTING_URL
  if (configured === undefined || configured === "") return "http://localhost:8810"
  const url = parseLoopbackEndpoint(configured, "Invalid development auto-routing endpoint")
  if (url.pathname !== "/") throw new AccountError("Invalid development auto-routing endpoint")
  return url.origin
}

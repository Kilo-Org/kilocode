import type { Auth } from "@/auth"
import { fetchDefaultModel, getKiloUrlFromToken, HEADER_ORGANIZATIONID, KILO_API_BASE } from "@kilocode/kilo-gateway"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { parseServiceOrigin, resolveKiloApiOrigin } from "@/kilocode/cloud/origin"

export type Options = {
  kilocodeOrganizationId?: string
  baseURL?: string
  apiKey?: string
  kilocodeToken?: string
  headers?: unknown
}

export function token(options: Options | undefined, info: Auth.Info | undefined) {
  if (usesManagedKiloAccount()) return undefined
  if (process.env.KILO_API_KEY) return process.env.KILO_API_KEY
  if (info?.type === "oauth") return info.access
  if (info?.type === "api") return info.key
  if (options?.kilocodeToken != null) return options.kilocodeToken
  return options?.apiKey || undefined
}

function scoped(url: string) {
  return URL.parse(url)
    ?.pathname.match(/\/api\/organizations\/([^/]+)/)
    ?.at(1)
}

// An unverified claim can constrain selection, but only Cloud can authorize it.
export function signed(bearer?: string): unknown {
  const parts = bearer?.split(".")
  const body = parts?.at(1)
  if (parts?.length !== 3 || !body || body.length > 24_000 || !/^[\w-]+$/.test(body)) return undefined
  try {
    const claims: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"))
    return typeof claims === "object" && claims !== null && "organizationId" in claims
      ? claims.organizationId
      : undefined
  } catch {
    // Opaque credentials have no local scope hint; Cloud validates their actual scope.
    return undefined
  }
}

export function loopbackGateway(url: URL) {
  const value = process.env.KILO_AI_GATEWAY_URL
  if (!value) return false
  const base = URL.parse(value)
  if (!base || base.username || base.password || base.search || base.hash || base.origin !== url.origin) return false
  if (!base.pathname.startsWith("/api/")) return false
  try {
    if (parseServiceOrigin(`http://${base.host}`, { allowHttpLoopback: true }) !== `http://${base.host}`) return false
  } catch {
    return false
  }
  const prefix = base.pathname.replace(/\/+$/, "")
  return url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)
}

export function organization(options: Options | undefined, info: Auth.Info | undefined) {
  if (usesManagedKiloAccount()) return undefined
  const bearer = token(options, info)
  const claim = signed(bearer)
  return (
    process.env.KILO_ORG_ID ||
    (info?.type === "oauth" ? info.accountId : undefined) ||
    options?.kilocodeOrganizationId ||
    scoped(getKiloUrlFromToken(options?.baseURL ?? "", bearer ?? "")) ||
    (typeof claim === "string" ? claim.toLowerCase() : undefined)
  )
}

export function compatible(options: { baseURL?: string; kilocodeToken?: string; kilocodeOrganizationId?: string }) {
  const org = scoped(getKiloUrlFromToken(options.baseURL ?? "", options.kilocodeToken ?? ""))
  return !org || !options.kilocodeOrganizationId || org === options.kilocodeOrganizationId
}

export type ScopeProvider = {
  api?: string
  options?: Options
  models?: Record<string, { headers?: unknown } | undefined>
}

export type ScopeBindings = {
  kind: "personal" | "selected" | "unavailable"
  organization?: string
  current?: string
  bearer?: string
  stored?: string
  embedded: URL | null
  previous: URL | null
  url: URL | null | undefined
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const normalizeScope = (value: unknown) =>
  typeof value === "string" && uuidPattern.test(value) ? value.toLowerCase() : undefined

const organizationPath = (url?: URL | null) => {
  const match = url?.pathname.match(/\/api\/(?:(?:gateway\/)?v1\/)?organizations(?:\/([^/]+))?(?:\/|$)/)
  return match ? (match.at(1) ?? "") : undefined
}

const organizationHeaders = (headers: unknown) => {
  if (!headers || typeof headers !== "object") return []
  return Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === HEADER_ORGANIZATIONID.toLowerCase())
    .map(([, value]): unknown => value)
}

/**
 * The organization the execution selector binds a token to: the account organization, explicit
 * provider options, the token's embedded scope, provider or model organization headers, and an
 * optional session override. A conflicting or unreadable binding is unavailable, never personal.
 */
export function resolveScope(input: {
  provider?: ScopeProvider
  info?: Auth.Info
  env?: string | undefined
  override?: string | undefined
}): ScopeBindings {
  const provider = input.provider
  const info = input.info
  const env = input.env || undefined
  const options = provider?.options
  const value: unknown = token(options, info)
  const bearer = typeof value === "string" ? value : undefined
  const stored = info?.type === "oauth" ? info.access : info?.type === "api" ? info.key : undefined
  const embedded = URL.parse(getKiloUrlFromToken("", bearer ?? ""))
  const previous = URL.parse(getKiloUrlFromToken("", stored ?? ""))
  const base = options?.baseURL || provider?.api
  const url = base
    ? URL.parse(base.replace(/\$\{([^}]+)\}/g, (value, name: string) => process.env[name] ?? value))
    : undefined
  const bindings = [
    options?.kilocodeOrganizationId || undefined,
    organizationPath(embedded),
    organizationPath(previous),
    organizationPath(url),
  ].filter((candidate) => candidate !== undefined)
  const hints = [env, info?.type === "oauth" ? info.accountId || undefined : undefined, ...bindings].filter(
    (candidate) => candidate !== undefined,
  )
  const headers = [
    ...organizationHeaders(options?.headers),
    ...Object.values(provider?.models ?? {}).flatMap((model) => organizationHeaders(model?.headers)),
  ]
  const current = hints.map(normalizeScope).find((candidate) => candidate !== undefined)
  const resolved = { bearer, stored, embedded, previous, url }
  if (hints.length || headers.length) {
    if (!current || [...hints, ...headers].some((candidate) => normalizeScope(candidate) !== current)) {
      return { kind: "unavailable", current, ...resolved }
    }
  }
  const organization = input.override ?? current
  if (!organization) return { kind: "personal", current, ...resolved }
  if (input.override && [...bindings, ...headers].some((candidate) => normalizeScope(candidate) !== input.override)) {
    return { kind: "unavailable", organization, current, ...resolved }
  }
  return { kind: "selected", organization, current, ...resolved }
}

export async function recommend(
  models: Readonly<Record<string, unknown>>,
  options: Options | undefined,
  info: Auth.Info | undefined,
  scope: string | null | undefined = organization(options, info),
) {
  if (usesManagedKiloAccount()) return undefined
  const first = Object.keys(models).at(0)
  if (!first) return undefined
  const org = scope ?? undefined
  const key = token(options, info)
  if (!compatible({ baseURL: options?.baseURL, kilocodeToken: key, kilocodeOrganizationId: org })) return undefined
  const fallback = org ? first : undefined
  const base = (() => {
    if (!org) return KILO_API_BASE
    try {
      return resolveKiloApiOrigin()
    } catch {
      return undefined
    }
  })()
  if (!base) return fallback
  const endpoint = getKiloUrlFromToken(options?.baseURL || base, key ?? "")
  if (URL.parse(endpoint)?.origin !== URL.parse(base)?.origin) return fallback
  const model = await fetchDefaultModel(key, org, fallback, org ? { origin: base, redirect: "error" } : undefined)
  return Object.hasOwn(models, model) ? model : fallback
}

import type { Auth } from "@/auth"
import { getKiloUrlFromToken, HEADER_ORGANIZATIONID } from "@kilocode/kilo-gateway"

export type Options = {
  kilocodeOrganizationId?: string
  baseURL?: string
  apiKey?: string
  kilocodeToken?: string
  headers?: unknown
}

function scoped(url: string) {
  return URL.parse(url)
    ?.pathname.match(/\/api\/organizations\/([^/]+)/)
    ?.at(1)
}

/**
 * Legacy catalog helpers. The managed account is the only Kilo credential source, so these resolve nothing and
 * must never read an environment, stored auth or provider-config token.
 */
export function token(_options: Options | undefined, _info: Auth.Info | undefined): undefined {
  return undefined
}

export function organization(_options: Options | undefined, _info: Auth.Info | undefined): undefined {
  return undefined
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
  _models: Readonly<Record<string, unknown>>,
  _options: Options | undefined,
  _info: Auth.Info | undefined,
  _scope?: string | null | undefined,
): Promise<string | undefined> {
  return undefined
}

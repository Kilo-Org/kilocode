import type { Auth } from "@/auth"
import { fetchDefaultModel, getKiloUrlFromToken, KILO_API_BASE } from "@kilocode/kilo-gateway"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { resolveKiloApiOrigin } from "@/kilocode/cloud/origin"

type Options = { kilocodeOrganizationId?: string; baseURL?: string; apiKey?: string; kilocodeToken?: string }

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

export function organization(options: Options | undefined, info: Auth.Info | undefined) {
  if (usesManagedKiloAccount()) return undefined
  return (
    process.env.KILO_ORG_ID ||
    (info?.type === "oauth" ? info.accountId : undefined) ||
    options?.kilocodeOrganizationId ||
    scoped(getKiloUrlFromToken(options?.baseURL ?? "", token(options, info) ?? ""))
  )
}

export function compatible(options: { baseURL?: string; kilocodeToken?: string; kilocodeOrganizationId?: string }) {
  const org = scoped(getKiloUrlFromToken(options.baseURL ?? "", options.kilocodeToken ?? ""))
  return !org || !options.kilocodeOrganizationId || org === options.kilocodeOrganizationId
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

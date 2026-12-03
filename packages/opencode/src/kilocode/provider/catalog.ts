import type { Auth } from "@/auth"
import { getKiloUrlFromToken } from "@kilocode/kilo-gateway"

type Options = { kilocodeOrganizationId?: string; baseURL?: string; apiKey?: string; kilocodeToken?: string }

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

export async function recommend(
  _models: Readonly<Record<string, unknown>>,
  _options: Options | undefined,
  _info: Auth.Info | undefined,
  _scope?: string | null | undefined,
): Promise<string | undefined> {
  return undefined
}

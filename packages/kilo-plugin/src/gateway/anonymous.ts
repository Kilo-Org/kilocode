// The signed-out scope of the managed Gateway.
//
// Product and marketing decision: signed-out users see the full Gateway catalog, paid models included. The model
// picker is how a new user finds out what Kilo offers, and wanting a paid model is the reason to create an account.
// Sending to a paid model while signed out answers PAID_MODEL_AUTH_REQUIRED, which clients render as a sign-in
// prompt. Do not filter this catalog to free models and do not hide it until sign-in; both have shipped by accident
// before (#9628). Free models only come first, so that no one starts on a model that needs an account.
import { KiloDefaults, KiloHeaders } from "@kilocode/gateway-core"
import type { GatewayRefusal, ManagedAccountController, ManagedAccountStatus } from "./managed-helpers"

/** Stands in for both the account version and the billing identity, which are digests and never this word. */
export const ANONYMOUS = "anonymous"

export interface Live {
  readonly status: ManagedAccountStatus
  readonly organizationID: string | null
  readonly identity: string | undefined
  /** The durable store is verifiably empty, as opposed to a sign-out the driver could not confirm. */
  readonly signedOut: boolean
}

/** Who the catalog and inference run as: the signed-in account, the anonymous scope, or no one. */
export function activeScope(live: Live) {
  if (live.status.state === "signed_in" && live.status.version !== undefined && live.identity !== undefined)
    return { version: live.status.version, identity: live.identity, organizationID: live.organizationID }
  if (live.signedOut && !organizationRequired())
    return { version: ANONYMOUS, identity: ANONYMOUS, organizationID: null }
  return undefined
}

/** A process pinned to an organization must not send its prompts outside that organization's policy. */
export function organizationRequired(env: Readonly<Record<string, string | undefined>> = process.env) {
  if (env.KILO_ORG_ID) return true
  return (
    env.KILO_ORGANIZATION_SCOPE === "window" &&
    Boolean(env.KILO_ORGANIZATION_ID) &&
    env.KILO_ORGANIZATION_ID !== "personal"
  )
}

export const ORGANIZATION_SIGN_IN = {
  failure: { kind: "unauthenticated" },
  remedy: "Sign in to Kilo to use the configured organization.",
} as const

/** Clients without a stored choice use the first model, so the free router and then the free models lead. */
export function freeFirst<T extends { readonly id: string; readonly free: boolean }>(models: readonly T[]): T[] {
  const rank = (model: T) => (model.id === KiloDefaults.DEFAULT_FREE_MODEL ? 0 : model.free ? 1 : 2)
  return models.toSorted((a, b) => rank(a) - rank(b))
}

/** Authorizes one Gateway request for a scope: the driver mints for an account, the public key serves the rest. */
export async function authorizeScope(
  account: ManagedAccountController,
  version: string,
  request: Request,
  signal: AbortSignal,
): Promise<GatewayRefusal> {
  if (version !== ANONYMOUS) return account.authorizeGateway(version, request, signal)
  // The driver pins the destination of an account request; config can override the base URL here too.
  const base = new URL(`${account.gatewayBase().replace(/\/+$/, "")}/`)
  const target = new URL(request.url)
  if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname))
    throw new Error("Kilo Gateway request targeted an unexpected endpoint.")
  // A configured header or a request hook can carry a credential; none may leave with an anonymous request.
  for (const name of ["x-api-key", "proxy-authorization", "cookie", KiloHeaders.HEADER_ORGANIZATION])
    request.headers.delete(name)
  request.headers.set("authorization", `Bearer ${ANONYMOUS}`)
  return { refuse: async () => {} }
}

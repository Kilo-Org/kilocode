// The signed-out scope of the managed Gateway.
//
// Product and marketing decision: signed-out users see the full Gateway catalog, paid models included. The model
// picker is how a new user finds out what Kilo offers, and wanting a paid model is the reason to create an account.
// Sending to a paid model while signed out answers PAID_MODEL_AUTH_REQUIRED, which clients render as a sign-in
// prompt. Do not filter this catalog to free models and do not hide it until sign-in; both have shipped by accident
// before (#9628). Free models only come first, so that no one starts on a model that needs an account.
import { KiloDefaults, KiloHeaders } from "@kilocode/gateway-core"
import type { Entry } from "@opencode/schema/config"
import type { EventDomain } from "@opencode/plugin/effect/event"
import { Effect, Stream } from "effect"
import type { GatewayRefusal, ManagedAccountController, ManagedAccountStatus } from "./managed-helpers"

/** Stands in for both the account version and the billing identity, which are digests and never this word. */
export const ANONYMOUS = "anonymous"

export interface Live {
  readonly status: ManagedAccountStatus
  readonly organizationID: string | null
  readonly identity: string | undefined
  /** The durable store is verifiably empty, as opposed to a sign-out the driver could not confirm. */
  readonly signedOut: boolean
  /** Only read while signed out. */
  readonly organizationRequired?: boolean
}

/** Who the catalog and inference run as: the signed-in account, the anonymous scope, or no one. */
export function activeScope(live: Live) {
  if (live.status.state === "signed_in" && live.status.version !== undefined && live.identity !== undefined)
    return { version: live.status.version, identity: live.identity, organizationID: live.organizationID }
  if (live.signedOut && !live.organizationRequired)
    return { version: ANONYMOUS, identity: ANONYMOUS, organizationID: null }
  return undefined
}

const ORGANIZATION_PATH = /\/api\/(?:(?:gateway\/)?v1\/)?organizations(?:\/|$)/

/**
 * Whether this process or its configuration names an organization. Its prompts must not leave outside that
 * organization's policy, so the anonymous scope is not a stand-in for it.
 */
export function organizationRequired(
  account: ManagedAccountController,
  entries: readonly Entry[],
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  if (env.KILO_ORG_ID || account.organizationRequired?.()) return true
  const configs = entries.flatMap((entry) => (entry.type === "document" ? [entry.info.providers?.kilo ?? {}] : []))
  // Later documents win, so a project can reset an organization that the global config names.
  const settings: Record<string, unknown> = Object.assign({}, ...configs.map((kilo) => kilo.settings))
  return (
    Boolean(settings.kilocodeOrganizationId) ||
    (typeof settings.baseURL === "string" && ORGANIZATION_PATH.test(settings.baseURL)) ||
    configs
      .flatMap((kilo) => [kilo.headers, ...Object.values(kilo.models ?? {}).map((model) => model.headers)])
      .some((headers) =>
        Object.keys(headers ?? {}).some((name) => name.toLowerCase() === KiloHeaders.HEADER_ORGANIZATION.toLowerCase()),
      )
  )
}

/**
 * Core resolves the model again for every retry and continuing step, and the new model carries the identity of that
 * moment. Remember who a session's execution started as, so signing in midway does not resend an anonymous prompt
 * under the account; `sessionScope` durably guards the other direction. Requests outside an execution, such as a new
 * title, are decisions of their own.
 */
export const executionFence = Effect.fnUntraced(function* (events: EventDomain) {
  const started = new Map<string, string>()
  const running = new Set<string>()
  yield* events
    .subscribe({
      types: [
        "session.execution.started",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
      ],
    })
    .pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          started.delete(event.data.sessionID)
          if (event.type === "session.execution.started") running.add(event.data.sessionID)
          if (event.type !== "session.execution.started") running.delete(event.data.sessionID)
        }),
      ),
      Effect.ignore,
      Effect.forkScoped({ startImmediately: true }),
    )
  return {
    /** Whether a request prepared under one identity may be sent under the live one. */
    holds(sessionID: string | null, prepared: string, identity: string) {
      if (prepared !== identity) return false
      if (sessionID === null) return true
      const first = started.get(sessionID)
      if (first === undefined || !running.has(sessionID)) {
        started.set(sessionID, identity)
        return true
      }
      return first === identity || (first !== ANONYMOUS && identity !== ANONYMOUS)
    },
  }
})

// Everything else, such as a configured credential or organization header of any name, stays out of the request.
const HEADERS = new Set(
  [
    "accept",
    "anthropic-beta",
    "anthropic-version",
    "content-type",
    "http-referer",
    "openai-beta",
    "user-agent",
    "x-kilo-session",
    "x-source",
    "x-title",
    KiloHeaders.HEADER_EDITOR,
    KiloHeaders.HEADER_FEATURE,
    KiloHeaders.HEADER_MACHINE,
    KiloHeaders.HEADER_MODE,
    KiloHeaders.HEADER_PARENT_TASK,
    KiloHeaders.HEADER_PROJECT,
    KiloHeaders.HEADER_TASK,
    KiloHeaders.HEADER_TESTER,
  ].map((name) => name.toLowerCase()),
)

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
  // A model or variant can name an organization that the provider config does not.
  if (ORGANIZATION_PATH.test(target.pathname)) throw new Error(ORGANIZATION_SIGN_IN.remedy)
  for (const name of [...request.headers.keys()]) if (!HEADERS.has(name)) request.headers.delete(name)
  request.headers.set("authorization", `Bearer ${ANONYMOUS}`)
  return { refuse: async () => {} }
}

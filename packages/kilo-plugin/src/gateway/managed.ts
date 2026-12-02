// The CLI injects the active managed account; the plugin never reads or writes its stored grant.
import type {
  IntegrationManagedCompletion,
  IntegrationOAuthMethodRegistration,
} from "@opencode/plugin/effect/integration"
import { define } from "@opencode/plugin/effect/plugin"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Integration } from "@opencode/schema/integration"
import { IntegrationID, IntegrationMethodID } from "@opencode/schema/integration-id"
import { Context, Effect, Option, Schema, Scope } from "effect"
import { KiloHeaders, KiloModels } from "@kilocode/gateway-core"
import { Provider } from "@opencode/schema/provider"
import { toModelInfo } from "./index"

const id = IntegrationID.make("kilo")
const providerID = Provider.ID.make("kilo")
const catalogEnvelope = Schema.decodeUnknownOption(Schema.Struct({ data: Schema.Array(Schema.Unknown) }))
// The existing Gateway device method keeps its stable ID; the browser (loopback PKCE) sign-in is an explicit partner
// method, so a client that knows only the device method keeps working.
const deviceMethodID = IntegrationMethodID.make("device")
const loopbackMethodID = IntegrationMethodID.make("loopback")
// The legacy `server` field is a Gateway API base, which this mode has none of. Keep the field for clients that read it.
const MANAGED_SERVER = "uts"

export interface ManagedAuthorization {
  readonly url: string
  readonly instructions: string
  readonly expiresAt?: number
  readonly complete: () => Promise<{
    readonly displayName: string
    readonly confirmationRequired?: true
    readonly account?: { readonly email: string; readonly name: string | null }
  }>
  readonly confirm?: () => Promise<{ displayName: string }>
  readonly cancel: () => void
}

export type ManagedAccountStatus =
  | { readonly state: "signed_out"; readonly version?: null }
  | { readonly state: "pending" }
  | { readonly state: "signed_in"; readonly displayName: string; readonly version?: string }
  | { readonly state: "failed"; readonly reason: string; readonly retryAfterSeconds?: number }

export interface ManagedProfile {
  readonly email: string
  readonly name: string | null
  readonly accountVersion?: string
}

export interface ManagedBalance {
  readonly balance: number | null
  readonly isDepleted: boolean
  readonly accountVersion?: string
}

/** The driver of the managed sign-in, injected by the CLI host (`createManagedAccount()` in the CLI account layer). */
export interface ManagedAccountController {
  /** Exact legacy Kilo row presence from the host's live credential service; it carries no credential data. */
  readonly legacyAccountPresent?: Effect.Effect<boolean>
  authorize(flow: "device" | "loopback", signal: AbortSignal): Promise<ManagedAuthorization>
  /** The guided first UTS sign-in of an existing account; only the selected reconnect path calls it. */
  reconnect(request: { flow: "device" | "loopback" }, signal: AbortSignal): Promise<ManagedAuthorization>
  status(signal: AbortSignal): Promise<ManagedAccountStatus>
  profile(signal: AbortSignal): Promise<ManagedProfile>
  balance(signal: AbortSignal): Promise<ManagedBalance>
  gatewayBase(): string
  authorizeGateway(accountVersion: string, request: Request, signal: AbortSignal): Promise<void>
  logout(signal: AbortSignal): Promise<void>
}

export class ManagedAccount extends Context.Service<ManagedAccount, ManagedAccountController>()(
  "@kilocode/kilo-plugin/ManagedAccount",
) {}

// The controller's closed failure set. The wire and the logs only ever carry one of these codes and one of the fixed
// messages below; an unknown error never leaks its message.
type FailureCode =
  | "already_signed_in"
  | "account_busy"
  | "account_mismatch"
  | "sign_in_in_progress"
  | "cancelled"
  | "rate_limited"
  | "denied"
  | "expired"
  | "inactive"
  | "invalid_request"
  | "revocation_pending"
  | "store_unavailable"
  | "not_available_in_this_mode"
  | "unavailable"

const FAILURE_CODES: Record<FailureCode, true> = {
  already_signed_in: true,
  account_busy: true,
  account_mismatch: true,
  sign_in_in_progress: true,
  cancelled: true,
  rate_limited: true,
  denied: true,
  expired: true,
  inactive: true,
  invalid_request: true,
  revocation_pending: true,
  store_unavailable: true,
  not_available_in_this_mode: true,
  unavailable: true,
}

const FAILURE_MESSAGE: Record<FailureCode, string> = {
  already_signed_in: "A Kilo personal account is already signed in.",
  account_busy: "Another Kilo account operation is in progress.",
  account_mismatch: "That Kilo account is not the account this profile expects.",
  sign_in_in_progress: "A Kilo sign-in is already in progress.",
  rate_limited: "Kilo rate limited this account request; retry later.",
  cancelled: "The Kilo account operation was cancelled.",
  denied: "The Kilo sign-in was denied.",
  expired: "The Kilo sign-in expired.",
  inactive: "Not signed in to the Kilo personal account.",
  invalid_request: "The Kilo account request was rejected.",
  revocation_pending: "Kilo sign-out is pending; retry the sign-out.",
  store_unavailable: "The Kilo account store is unavailable.",
  not_available_in_this_mode: "Not available in the managed account mode.",
  unavailable: "The Kilo account operation failed.",
}

function failureCode(error: unknown): FailureCode {
  if (typeof error === "object" && error !== null && "reason" in error) {
    const reason = error.reason
    if (typeof reason === "string" && reason in FAILURE_CODES) return reason as FailureCode
  }
  return error instanceof Error && error.name === "AbortError" ? "cancelled" : "unavailable"
}

const MAX_RETRY_AFTER_SECONDS = 600

// The controller bounds a rate-limit hint to 1..600s; clamp again so the wire schema stays bounded whatever a driver
// reports. Other failures never carry a retry hint.
function boundedRetryAfter(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Math.ceil(value)))
    : undefined
}

function failureRetryAfter(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "retryAfterSeconds" in error
    ? boundedRetryAfter(error.retryAfterSeconds)
    : undefined
}

// The generic integration edge preserves this tagged failure: a rate limit stays a rate limit (with its bounded retry)
// instead of becoming the generic "managed authorization failed". The cause stays in-process.
function authorizationFailure(error: unknown) {
  const code = failureCode(error)
  const retry = code === "rate_limited" ? boundedRetryAfter(failureRetryAfter(error)) : undefined
  return new Integration.ManagedFailure({
    cause: error,
    ...(code === "rate_limited"
      ? { reason: "rate_limited" as const, ...(retry === undefined ? {} : { retryAfterSeconds: retry }) }
      : {}),
  })
}

function failedStatus(reason: string, retryAfterSeconds?: number) {
  const retry = boundedRetryAfter(retryAfterSeconds)
  return { state: "failed" as const, reason, ...(retry === undefined ? {} : { retryAfterSeconds: retry }) }
}

function authStatus(status: ManagedAccountStatus, legacyAccount: boolean): KiloGatewayRpc.AuthStatus {
  return {
    legacyAccount,
    // Legacy readers that ignore `uts` see a usable account while signed in and none otherwise.
    authenticated: status.state === "signed_in",
    organizationID: null,
    server: MANAGED_SERVER,
    uts: status.state === "failed" ? failedStatus(status.reason, status.retryAfterSeconds) : status,
  }
}

export const KiloManagedGatewayPlugin = define<ManagedAccount | Scope.Scope>({
  id: "kilocode.gateway.managed",
  effect: Effect.fn(function* (ctx) {
    const account = yield* ManagedAccount
    const legacyPresent = account.legacyAccountPresent ?? Effect.succeed(false)

    const readStatus = Effect.tryPromise({
      try: (signal) => account.status(signal),
      catch: (error) => error,
    }).pipe(
      // A store or keyring failure must not hide the account mode: report its closed failure code in `uts` instead of
      // failing `authStatus`, and never echo the underlying message.
      Effect.catch((error) => Effect.succeed(failedStatus(failureCode(error), failureRetryAfter(error)))),
    )

    const baseURL = account.gatewayBase()
    const headers = KiloHeaders.provider({ version: ctx.app.version })
    let catalog: { version: string; models: readonly KiloModels.Model[] } | undefined
    let catalogRevision = 0
    const refreshCatalog = Effect.fnUntraced(function* () {
      const revision = ++catalogRevision
      const status = yield* readStatus
      let next: typeof catalog
      if (status.state === "signed_in" && status.version !== undefined) {
        const version = status.version
        next = yield* Effect.tryPromise(async (signal) => {
          const signalForCatalog = AbortSignal.any([signal, AbortSignal.timeout(6_000)])
          const request = new Request(`${baseURL}/models`, { headers, redirect: "error", signal: signalForCatalog })
          await account.authorizeGateway(version, request, signalForCatalog)
          const response = await fetch(request)
          if (!response.ok) return undefined
          const parsed = catalogEnvelope(await response.json())
          if (Option.isNone(parsed)) return undefined
          const current = await account.status(signalForCatalog)
          if (current.state !== "signed_in" || current.version !== version) return undefined
          return { version, models: KiloModels.catalogModels(parsed.value, false) }
        }).pipe(Effect.orElseSucceed(() => undefined))
      }
      if (revision !== catalogRevision) return
      catalog = next
      yield* ctx.provider.reload()
    })

    yield* ctx.provider.transform((editor) => {
      const models = catalog?.models ?? []
      if (models.length === 0) {
        editor.remove(providerID)
        return
      }
      editor.add({
        info: {
          id: providerID,
          name: "Kilo Gateway",
          integrationID: id,
          activation: "enabled",
          package: "@opencode/ai/providers/openrouter",
          settings: { baseURL, apiKey: "managed-account", transport: "http" },
          headers,
        },
        models: models.map((model) => toModelInfo(model, baseURL, headers, true)),
      })
    })
    yield* ctx.session.hook(
      "http.request",
      (event) =>
        Effect.tryPromise(async (signal) => {
          const current = catalog
          if (!current?.models.some((model) => model.id === event.model.id)) {
            throw new Error("The Kilo model is not in the managed account catalog.")
          }
          event.request.headers.delete(KiloHeaders.HEADER_ORGANIZATION)
          await account.authorizeGateway(current.version, event.request, signal)
          if (catalog !== current) throw new Error("The Kilo account catalog changed before inference.")
          event.redirect = "error"
        }).pipe(Effect.orDie),
      { providerID },
    )
    yield* Effect.forkScoped(refreshCatalog())

    const begin = (flow: "device" | "loopback", reconnect: boolean) =>
      Effect.gen(function* () {
        const abort = new AbortController()
        yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()))
        // An explicit reconnect is refused before any challenge unless the legacy entry exists.
        if (reconnect) {
          const legacy = yield* legacyPresent
          if (!legacy) return yield* Effect.fail(authorizationFailure({ reason: "invalid_request" }))
        }
        const attempt = yield* Effect.tryPromise({
          try: () => (reconnect ? account.reconnect({ flow }, abort.signal) : account.authorize(flow, abort.signal)),
          catch: (error) => authorizationFailure(error),
        })
        // The attempt is a live device-poll or loopback listener; close it with the plugin scope when the client goes
        // away without completing (a canceled attempt, a disposed Location, a refused completion).
        let closed = false
        const close = () => {
          if (closed) return
          closed = true
          attempt.cancel()
          abort.abort()
        }
        yield* Effect.addFinalizer(() => Effect.sync(close))
        return {
          mode: "auto" as const,
          url: attempt.url,
          instructions: attempt.instructions,
          ...(attempt.expiresAt === undefined ? {} : { expiresAt: attempt.expiresAt }),
          callback: Effect.tryPromise({
            try: () => attempt.complete(),
            catch: (error) => authorizationFailure(error),
          }).pipe(
            Effect.flatMap((result): Effect.Effect<IntegrationManagedCompletion, Integration.ManagedFailure> => {
              if (result.confirmationRequired !== true)
                return refreshCatalog().pipe(Effect.as({ type: "active" as const, displayName: result.displayName }))
              const { confirm } = attempt
              if (!reconnect || !result.account || !confirm)
                return Effect.fail(authorizationFailure({ reason: "invalid_request" }))
              return Effect.succeed({
                type: "confirm" as const,
                displayName: result.displayName,
                email: result.account.email,
                ...(result.account.name === null ? {} : { name: result.account.name }),
                confirm: () =>
                  Effect.tryPromise({ try: confirm, catch: (error) => authorizationFailure(error) }).pipe(
                    Effect.tap(() => refreshCatalog()),
                    Effect.map(({ displayName }) => ({ type: "active" as const, displayName })),
                  ),
              })
            }),
          ),
        }
      })

    const registration = (methodID: IntegrationMethodID, label: string, flow: "device" | "loopback") =>
      ({
        integrationID: id,
        method: { id: methodID, type: "oauth", label },
        // A credentialless method: core persists nothing and the gateway RPCs are the only account surface.
        managed: true,
        authorize: (_answer, selection) => begin(flow, selection?.reconnect === true),
      }) satisfies IntegrationOAuthMethodRegistration

    yield* ctx.integration.transform((editor) => {
      editor.method.update(registration(deviceMethodID, "Kilo Gateway (Device Authorization)", "device"))
      editor.method.update(registration(loopbackMethodID, "Kilo Gateway (Browser Sign-In)", "loopback"))
    })

    // A signed-out controller answers `inactive`; a destination that refuses UTS is a typed unavailable; every other
    // closed failure (store, issuer, revocation) is a real failure with a constant message.
    const readFailure = (error: unknown) => {
      const code = failureCode(error)
      return code === "not_available_in_this_mode"
        ? ("not_available_in_this_mode" as const)
        : code === "inactive"
          ? ("unauthorized" as const)
          : ("failed" as const)
    }

    yield* ctx.rpc
      .register(KiloGatewayRpc.Definition, {
        authStatus: () =>
          Effect.gen(function* () {
            const legacyAccount = yield* legacyPresent
            return authStatus(yield* readStatus, legacyAccount)
          }),
        "auth.logout": (_input, context) =>
          Effect.tryPromise({
            try: (signal) => account.logout(signal),
            catch: (error) => context.error(readFailure(error), FAILURE_MESSAGE[failureCode(error)]),
          }).pipe(
            Effect.tap(() => refreshCatalog()),
            Effect.as({}),
          ),
        profile: (_input, context) =>
          Effect.gen(function* () {
            const profile = yield* Effect.tryPromise({
              try: (signal) => account.profile(signal),
              catch: (error) => error,
            }).pipe(Effect.mapError((error) => context.error(readFailure(error), FAILURE_MESSAGE[failureCode(error)])))
            return {
              email: profile.email,
              ...(profile.name ? { name: profile.name } : {}),
              organizations: [],
              hasPersonalAccount: true,
              organizationID: null,
              ...(profile.accountVersion === undefined ? {} : { accountVersion: profile.accountVersion }),
            }
          }),
        balance: (_input, context) =>
          Effect.gen(function* () {
            const balance = yield* Effect.tryPromise({
              try: (signal) => account.balance(signal),
              catch: (error) => error,
            }).pipe(Effect.mapError((error) => context.error(readFailure(error), FAILURE_MESSAGE[failureCode(error)])))
            return {
              balance: balance.balance,
              isDepleted: balance.isDepleted,
              ...(balance.accountVersion === undefined ? {} : { accountVersion: balance.accountVersion }),
            }
          }),
        kiloPass: (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        byok: (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        codingPlans: (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        codingPlanUsage: (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "organization.set": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        modes: (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        notifications: (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        models: () => Effect.sync(() => KiloModels.entries(catalog?.models ?? [])),
        "catalog.status": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "models.images": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "models.transcriptions": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "audio.transcriptions": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "models.embeddings": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "autocomplete.fimTarget": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "autocomplete.fim": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "session.metadata": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "routers.list": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "routers.add": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "routers.remove": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "routers.evalPlan": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "routers.evalCase": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "routers.evalConfig": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "routers.evalResult": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
      })
      .pipe(Effect.orDie)
  }),
})

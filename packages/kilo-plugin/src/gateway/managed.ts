// The CLI injects the active managed account; the plugin never reads or writes its stored grant.
import type {
  IntegrationManagedCompletion,
  IntegrationOAuthMethodRegistration,
} from "@opencode/plugin/effect/integration"
import { define } from "@opencode/plugin/effect/plugin"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Integration } from "@opencode/schema/integration"
import { Session } from "@opencode/schema/session"
import { IntegrationID, IntegrationMethodID } from "@opencode/schema/integration-id"
import { Context, Effect, Option, Schema, Scope, Stream } from "effect"
import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import * as Transport from "@opencode/core/kilocode/managed-gateway-transport"
import * as GatewayPrivacy from "./privacy"
import { KiloCustomRouter, KiloErrors, KiloHeaders, KiloModels, KiloStream } from "@kilocode/gateway-core"
import { Provider } from "@opencode/schema/provider"
import { KiloGatewayAccounts } from "./accounts"
import { GatewayRouters } from "./routers.js"
import { imageGenerationEnabled, toImageModelInfo, toModelInfo } from "./index"

const id = IntegrationID.make("kilo")
const providerID = Provider.ID.make("kilo")
const catalogEnvelope = Schema.decodeUnknownOption(Schema.Struct({ data: Schema.Array(Schema.Unknown) }))
// The existing Gateway device method keeps its stable ID; the browser (loopback PKCE) sign-in is an explicit partner
// method, so a client that knows only the device method keeps working.
const deviceMethodID = IntegrationMethodID.make("device")
const loopbackMethodID = IntegrationMethodID.make("loopback")
// The legacy `server` field is a Gateway API base, which this mode has none of. Keep the field for clients that read it.
const MANAGED_SERVER = "uts"
// Upstream OpenCode request identity. The Gateway attributes through the X-KILOCODE-* headers, so these are removed at
// the last boundary and replaced by the Kilo request identity.
const UPSTREAM_REQUEST_HEADERS = [
  "x-opencode-session-id",
  "x-opencode-parent-session-id",
  "x-opencode-project",
  "x-opencode-session",
  "x-opencode-client",
]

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
  | {
      readonly state: "signed_in"
      readonly displayName: string
      readonly version?: string
      /** D312: a reconnect published the account but the exact legacy row removal has not succeeded yet. */
      readonly cleanupPending?: boolean
    }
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

export interface ManagedOrganization {
  readonly id: string
  readonly name: string
  readonly role?: string
  readonly managed?: boolean
}

/** One issuer-context snapshot: the profile, the selectable organizations and the current selection together. */
export interface ManagedOrganizations {
  readonly accountVersion: string
  readonly profile: ManagedProfile | undefined
  readonly organizations: readonly ManagedOrganization[]
  readonly selectedOrganizationId: string | null
  readonly hasPersonalAccount: boolean
  readonly lockedOrganizationId: string | null
  readonly lockedOrganization?: { readonly name: string; readonly status: "available" | "access_blocked" }
}

export interface ManagedPolicyToken {
  readonly access: string
  readonly expiresAt: number
  readonly origin: string
  readonly organization: string
  readonly accountVersion: string
}

/** The exact minted bearer one request was authorized with; calling it evicts only that mint. */
export interface GatewayRefusal {
  refuse(): Promise<void>
}

/** The driver of the managed sign-in, injected by the CLI host (`createManagedAccount()` in the CLI account layer). */
export interface ManagedAccountController {
  /** Exact legacy Kilo row presence from the host's live credential service; it carries no credential data. */
  readonly legacyAccountPresent?: Effect.Effect<boolean>
  /**
   * Retries only the exact persisted legacy Kilo row removal after a verified managed publish. It never enrolls,
   * is idempotent, and persists a cleanup-pending state until the removal succeeds (D312).
   */
  readonly retryLegacyCleanup?: (signal: AbortSignal) => Promise<void>
  authorize(flow: "device" | "loopback", signal: AbortSignal): Promise<ManagedAuthorization>
  /** The guided first UTS sign-in of an existing account; only the selected reconnect path calls it. */
  reconnect(request: { flow: "device" | "loopback" }, signal: AbortSignal): Promise<ManagedAuthorization>
  status(signal: AbortSignal): Promise<ManagedAccountStatus>
  profile(signal: AbortSignal): Promise<ManagedProfile>
  balance(signal: AbortSignal): Promise<ManagedBalance>
  gatewayBase(): string
  /**
   * Mints the bearer for exactly this request and returns the handle that evicts that exact mint. A late refusal
   * must not discard a newer bearer for the same account.
   */
  authorizeGateway(accountVersion: string, request: Request, signal: AbortSignal): Promise<GatewayRefusal>
  // The parity surface below is optional in the type so a driver without the issuer organization context keeps
  // serving the sign-in and catalog; every consumer refuses with `not_available_in_this_mode` when a member is
  // absent instead of guessing. The CLI driver provides all of them. None of them hands the plugin a stored
  // credential: tokens are minted per call inside the driver and only the minted bearer crosses back.
  /** The locally selected organization UUID, or null for the personal account. Reads the store, mints nothing. */
  readonly organization?: () => Promise<string | null>
  readonly organizations?: (refresh?: boolean, signal?: AbortSignal) => Promise<ManagedOrganizations>
  /**
   * Selects an organization (acquiring and publishing its policy grant) or clears the selection for `null`. The
   * driver enforces the enterprise verification (locked organization, disabled personal account, membership and
   * managed policy) for both, so this surface cannot bypass it.
   */
  readonly setOrganization?: (
    org: string | null,
    signal?: AbortSignal,
  ) => Promise<{ readonly organization: string | null; readonly accountVersion: string }>
  readonly policyToken?: (signal?: AbortSignal) => Promise<ManagedPolicyToken>
  readonly autoRoutingToken?: (
    accountVersion: string,
    purpose: KiloCustomRouter.Purpose,
    signal?: AbortSignal,
  ) => Promise<{ readonly access: string; readonly expiresAt: number; readonly accountVersion: string }>
  /** One Gateway request for this account version, routed to the selected organization when one is set. */
  readonly gatewayFetch?: (accountVersion: string, url: string, init: RequestInit) => Promise<Response>
  readonly managedApiBase?: () => string
  readonly managedAutoRoutingBase?: () => string | undefined
  readonly managedGatewayBase?: () => string
  logout(signal: AbortSignal): Promise<void>
}

export class ManagedAccount extends Context.Service<ManagedAccount, ManagedAccountController>()(
  "@kilocode/kilo-plugin/ManagedAccount",
) {}

/**
 * The catalog a Location's managed catalog owner last settled on, with the privacy decision its inventory was
 * filtered with. Read-only consumers (the final-inventory policy) read it instead of asking for a model list: a failed
 * catalog never starts another fetch, so an outage cannot become a loop. The owner keeps refresh, retry and backoff.
 */
export interface ManagedCatalogSnapshot {
  readonly version: string
  /** Every decoded chat row, including rows hidden from the inventory by the policy. */
  readonly models: readonly KiloModels.Model[]
  /** Every decoded image row; the provider suppresses one whose id the chat catalog already carries. */
  readonly images: readonly KiloModels.Model[]
  /** The `hide_prompt_training_models` value the owner published this inventory with. */
  readonly hideTraining: boolean
  /** Whether the owner published the image rows; the send boundary refuses image media while this is false. */
  readonly imageGeneration: boolean
}

interface CatalogPublication {
  snapshot?: ManagedCatalogSnapshot
}

const catalogPublications = new Map<string, CatalogPublication>()

function catalogPublicationKey(location: { readonly directory: string; readonly workspaceID?: string }) {
  // The key carries the workspace, so two worktrees at one directory never share an inventory.
  return JSON.stringify([location.directory, location.workspaceID ?? null])
}

export function managedCatalogSnapshot(location: {
  readonly directory: string
  readonly workspaceID?: string
}): ManagedCatalogSnapshot | undefined {
  return catalogPublications.get(catalogPublicationKey(location))?.snapshot
}

// A reload can activate a new instance before the old one disposes. Each claim installs a fresh slot, and a stale
// instance can neither publish into nor delete the slot that replaced it.
function claimCatalogPublication(location: { readonly directory: string; readonly workspaceID?: string }) {
  const key = catalogPublicationKey(location)
  const slot: CatalogPublication = {}
  catalogPublications.set(key, slot)
  return {
    publish(snapshot: ManagedCatalogSnapshot | undefined) {
      if (catalogPublications.get(key) !== slot) return
      slot.snapshot = snapshot
    },
    release() {
      if (catalogPublications.get(key) !== slot) return
      catalogPublications.delete(key)
    },
  }
}

// The controller's closed failure set lives in the shared schema (`Integration.ManagedFailureReason` with its one
// fixed message per code). The wire and the logs only ever carry one of these codes; an unknown error never leaks
// its message.
type FailureCode = Integration.ManagedFailureReason

const FAILURE_CODES: Record<FailureCode, true> = {
  already_signed_in: true,
  account_busy: true,
  account_mismatch: true,
  sign_in_in_progress: true,
  cancelled: true,
  cleanup_pending: true,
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

// The generic integration edge preserves this tagged failure: the typed reason (and a rate limit's bounded retry)
// survives instead of becoming the generic "managed authorization failed". The cause stays in-process.
function authorizationFailure(error: unknown) {
  const code = failureCode(error)
  const retry = code === "rate_limited" ? boundedRetryAfter(failureRetryAfter(error)) : undefined
  return new Integration.ManagedFailure({
    cause: error,
    reason: code,
    ...(retry === undefined ? {} : { retryAfterSeconds: retry }),
  })
}

function failedStatus(reason: string, retryAfterSeconds?: number) {
  const retry = boundedRetryAfter(retryAfterSeconds)
  return { state: "failed" as const, reason, ...(retry === undefined ? {} : { retryAfterSeconds: retry }) }
}

function authStatus(
  status: ManagedAccountStatus,
  legacyAccount: boolean,
  organizationID: string | null = null,
): KiloGatewayRpc.AuthStatus {
  return {
    legacyAccount,
    // Legacy readers that ignore `uts` see a usable account while signed in and none otherwise.
    authenticated: status.state === "signed_in",
    organizationID: status.state === "signed_in" ? organizationID : null,
    server: MANAGED_SERVER,
    uts: status.state === "failed" ? failedStatus(status.reason, status.retryAfterSeconds) : status,
  }
}

const decodeTranscriptions = Schema.decodeUnknownOption(
  Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })) }),
)
const decodeEmbeddings = Schema.decodeUnknownOption(KiloModels.EmbeddingCatalog)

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

    // D312: retry only the legacy row removal; the controller refuses when no verified active account exists, so
    // this never enrolls and never touches the managed grant.
    const retryCleanup = Effect.gen(function* () {
      const retry = account.retryLegacyCleanup
      if (!retry) return yield* Effect.fail({ reason: "not_available_in_this_mode" })
      yield* Effect.tryPromise({ try: (signal) => retry(signal), catch: (error) => error })
    })

    const directory = ctx.location.directory
    const apiBase = account.managedApiBase?.() ?? account.gatewayBase()
    // The selected organization from the driver's store read; mints nothing and never fails a status read.
    const readOrganization: Effect.Effect<string | null> = account.organization
      ? Effect.tryPromise({ try: () => account.organization!(), catch: (error) => error }).pipe(
          Effect.orElseSucceed(() => null),
        )
      : Effect.succeed(null)
    // Status and organization from one account generation: a switch bumps the account version, so when the
    // version moved between the two reads the organization is read again instead of pairing a stale selection
    // with the new version (no TOCTOU snapshot).
    const readStatusWithOrg = Effect.gen(function* () {
      const status = yield* readStatus
      if (status.state !== "signed_in" || status.version === undefined)
        return { status, organizationID: null as string | null }
      const organizationID = yield* readOrganization
      const again = yield* readStatus
      if (again.state === "signed_in" && again.version === status.version) return { status, organizationID }
      if (again.state !== "signed_in") return { status: again, organizationID: null as string | null }
      return { status: again, organizationID: yield* readOrganization }
    })

    const baseURL = account.gatewayBase()
    const headers = KiloHeaders.provider({ version: ctx.app.version })
    const config = yield* Effect.serviceOption(Config.Service)
    if (Option.isNone(config)) return yield* Effect.die(new Error("Kilo Gateway requires location config"))
    const privacy = KiloConfigPolicy.get(config.value)
    let hideTraining = (yield* privacy).hide_prompt_training_models
    let imageGeneration = imageGenerationEnabled(yield* config.value.entries())
    type Catalog =
      | {
          version: string
          organizationID: string | null
          models: readonly KiloModels.Model[]
          images: readonly KiloModels.Model[]
          fetchedAt: number
        }
      | { failure: KiloGatewayRpc.CatalogFailure; remedy?: string }
    let catalog: Catalog | undefined
    let pending: { version: string; organizationID: string | null; result: Promise<Catalog> } | undefined
    // The last signed-in generation this owner settled on; synchronous consumers (custom routers) read it
    // instead of minting or hitting the store on the request path.
    let snapshot: { version: string; organizationID: string | null } | undefined

    // The final-inventory policy reads this instead of requesting the catalog, so a failed refresh can never be
    // retried by a `provider.updated` reaction. Only this owner fetches.
    const publication = claimCatalogPublication(ctx.location)
    yield* Effect.addFinalizer(() => Effect.sync(() => publication.release()))
    const publish = (value: Catalog | undefined) =>
      publication.publish(
        value && !("failure" in value)
          ? {
              version: value.version,
              models: value.models,
              images: value.images,
              hideTraining,
              imageGeneration,
            }
          : undefined,
      )

    // A successful catalog is re-read after this long even for the same account version, so a receiver that was
    // briefly unreachable or returned an empty payload can recover without a sign-out.
    const CATALOG_FRESHNESS_MS = 5 * 60_000

    const loadCatalog = async (version: string, organizationID: string | null): Promise<Catalog> => {
      const signal = AbortSignal.timeout(6_000)
      const request = new Request(`${baseURL}/models`, { headers, redirect: "error", signal })
      try {
        const refusal = await account.authorizeGateway(version, request, signal)
        const response = await fetch(request, { redirect: "error", verbose: false, tls: { rejectUnauthorized: true } })
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            // The bearer was refused: evict exactly that mint so the next read mints again.
            await refusal.refuse()
            return { failure: { kind: "unauthorized", status: response.status } }
          }
          return { failure: { kind: "http", status: response.status } }
        }
        const parsed = catalogEnvelope(await response.json().catch(() => undefined))
        if (Option.isNone(parsed)) return { failure: { kind: "schema" } }
        const { models, images, decoded } = KiloModels.catalogDecode(parsed.value, false)
        // A nonempty payload with no decodable row is a schema failure, not an empty chat catalog.
        if (decoded === 0 && parsed.value.data.length > 0) return { failure: { kind: "schema" } }
        return { version, organizationID, models, images, fetchedAt: Date.now() }
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "reason" in error &&
          error.reason === "reauthorize_required"
        ) {
          return {
            failure: { kind: "unauthorized" },
            remedy: "Sign out of Kilo and sign in again to authorize Kilo Gateway.",
          }
        }
        return { failure: { kind: "network" } }
      }
    }

    const refreshCatalog = Effect.fnUntraced(function* () {
      const { status, organizationID } = yield* readStatusWithOrg
      if (status.state !== "signed_in" || status.version === undefined) {
        snapshot = undefined
        const changed = catalog !== undefined || pending !== undefined
        pending = undefined
        catalog = undefined
        publish(undefined)
        if (changed) yield* ctx.provider.reload()
        return undefined
      }
      const version = status.version
      snapshot = { version, organizationID }
      if (
        catalog &&
        "version" in catalog &&
        catalog.version === version &&
        catalog.organizationID === organizationID &&
        Date.now() - catalog.fetchedAt < CATALOG_FRESHNESS_MS
      ) {
        const next = (yield* privacy).hide_prompt_training_models
        const images = imageGenerationEnabled(yield* config.value.entries())
        if (hideTraining !== next || imageGeneration !== images) {
          hideTraining = next
          imageGeneration = images
          publish(catalog)
          yield* ctx.provider.reload()
        }
        return catalog
      }
      const wanted =
        pending?.version === version && pending.organizationID === organizationID
          ? pending
          : { version, organizationID, result: loadCatalog(version, organizationID) }
      pending = wanted
      const result = yield* Effect.promise(() => wanted.result)
      if (pending !== wanted) return catalog
      const current = yield* readStatusWithOrg
      const next = (yield* privacy).hide_prompt_training_models
      const images = imageGenerationEnabled(yield* config.value.entries())
      if (pending !== wanted) return catalog
      pending = undefined
      if (
        current.status.state !== "signed_in" ||
        current.status.version !== version ||
        current.organizationID !== organizationID
      ) {
        catalog = undefined
        publish(undefined)
        yield* ctx.provider.reload()
        return undefined
      }
      hideTraining = next
      imageGeneration = images
      catalog = result
      publish(result)
      yield* ctx.provider.reload()
      return result
    })

    const discover = yield* Effect.cachedWithTTL(
      refreshCatalog().pipe(Effect.timeoutOption("3 seconds"), Effect.asVoid),
      "1 second",
    )

    // A config change can flip the privacy decision or image generation without changing the account. Reapply those
    // flags to the catalog this owner already has; never fetch here, so the policy path stays free of catalog reads.
    const revalidate = Effect.gen(function* () {
      if (!catalog || "failure" in catalog) return
      const next = (yield* privacy).hide_prompt_training_models
      const images = imageGenerationEnabled(yield* config.value.entries())
      if (hideTraining === next && imageGeneration === images) return
      hideTraining = next
      imageGeneration = images
      publish(catalog)
      yield* ctx.provider.reload()
    }).pipe(Effect.catchCause(() => Effect.void))
    yield* ctx.event.subscribe().pipe(
      Stream.filter((event) => event.type === "config.updated"),
      Stream.runForEach(() => revalidate),
      Effect.forkScoped({ startImmediately: true }),
    )

    yield* ctx.provider.transform((editor) => {
      const current = catalog
      if (!current || "failure" in current) {
        editor.remove(providerID)
        return
      }
      const models = current.models.filter((model) => GatewayPrivacy.visible(model, hideTraining))
      const images = imageGeneration
        ? current.images.filter(
            (image) =>
              !current.models.some((chat) => chat.id === image.id) && GatewayPrivacy.visible(image, hideTraining),
          )
        : []
      if (models.length === 0 && images.length === 0) {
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
        models: [
          ...models.map((model) => toModelInfo(model, baseURL, headers, true, current.version)),
          ...images.map((model) => toImageModelInfo(model, baseURL, headers, current.version)),
        ],
      })
    })
    // v1 attributed the client feature to the root session's platform, not to the direct session.
    const rootPlatform = (sessionID: string) =>
      Effect.gen(function* () {
        let session = yield* ctx.session.get({ sessionID: Session.ID.make(sessionID) }).pipe(Effect.option)
        while (Option.isSome(session) && session.value.parentID)
          session = yield* ctx.session.get({ sessionID: session.value.parentID }).pipe(Effect.option)
        const platform = Option.isSome(session)
          ? session.value.metadata?.[KiloGatewayRpc.PLATFORM_METADATA_KEY]
          : undefined
        return typeof platform === "string" ? platform : undefined
      })
    const unregister = Transport.register(
      ctx.location,
      (input, request) =>
        Effect.gen(function* () {
          const current = yield* refreshCatalog()
          const rules = yield* privacy
          if (!current || "failure" in current) throw new Error("The Kilo Gateway catalog is unavailable.")
          // The turn was prepared under one account version; a replacement account must never receive it.
          const accountVersion = input.accountVersion
          if (accountVersion === undefined || current.version !== accountVersion)
            throw new Error("The Kilo account changed before inference.")
          // Validate the model that will actually receive the prompt: config can override the provider model id, and an
          // alias resolves to its catalog model before this point.
          if (
            !(input.media === "image" ? (imageGeneration ? current.images : []) : current.models).some(
              (entry) =>
                entry.id === input.outboundModelID && GatewayPrivacy.visible(entry, rules.hide_prompt_training_models),
            )
          ) {
            throw new Error("The Kilo model is not in the managed account catalog.")
          }
          const { body, headers } = yield* GatewayPrivacy.rewriteBytes(
            request,
            rules.hide_prompt_training_models,
            input.outboundModelID,
            input.media === "video",
          )
          const session = headers.get("x-opencode-session-id") ?? headers.get("x-opencode-session")
          const parentSessionID = headers.get("x-opencode-parent-session-id") ?? undefined
          // The feature is attributed to the root session's client platform; the request only carries direct identity.
          const platform = session ? yield* rootPlatform(session) : undefined
          const authorization = new Request(request.url, {
            method: request.method,
            headers,
          })
          for (const name of UPSTREAM_REQUEST_HEADERS) authorization.headers.delete(name)
          authorization.headers.delete(KiloHeaders.HEADER_ORGANIZATION)
          for (const [name, value] of Object.entries(
            KiloHeaders.request({
              version: ctx.app.version,
              ...(session ? { sessionID: session } : {}),
              ...(parentSessionID ? { parentSessionID } : {}),
              ...(platform ? { platform } : {}),
            }),
          ))
            authorization.headers.set(name, value)
          if (session) authorization.headers.set("x-kilo-session", session)
          const refusal = yield* Effect.tryPromise((signal) =>
            account.authorizeGateway(accountVersion, authorization, signal),
          ).pipe(Effect.orDie)
          if (catalog !== current) throw new Error("The Kilo account catalog changed before inference.")
          return {
            request,
            headers: authorization.headers,
            body,
            normalizeStream: KiloStream.transformResponse,
            normalizeError: KiloErrors.rewriteHttpResponse,
            // A Gateway refusal invalidates the exact minted bearer for the next request; the refused request is
            // never replayed and no fallback credential is used.
            refused: (status: number) =>
              status === 401 || status === 403
                ? Effect.tryPromise(() => refusal.refuse()).pipe(Effect.ignore)
                : Effect.void,
          }
        }),
      discover,
    )
    yield* Effect.addFinalizer(() => Effect.sync(unregister))

    // A demand-minted Gateway bearer for the credentialless consumers (Pages, indexing): the driver authorizes a
    // throwaway catalog request and only the minted bearer is read back off it. Nothing is cached here.
    const mintGateway = (version: string) =>
      Effect.tryPromise(async () => {
        const request = new Request(`${baseURL}/models`, { headers, redirect: "error" })
        await account.authorizeGateway(version, request, AbortSignal.timeout(10_000))
        const authorization = request.headers.get("authorization")
        return authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : undefined
      }).pipe(Effect.orElseSucceed(() => undefined))

    // The managed registrant of the account registry: identity without a bearer (`key` is the account version,
    // never a token), bearers demand-minted per purpose. Registering is what moves Pages and the browser policy
    // out of `starting` for a managed account; `changed` fires once per settled sign-in, sign-out and switch.
    const unregisterAccounts = KiloGatewayAccounts.register(directory, {
      read: () =>
        readStatusWithOrg.pipe(
          Effect.map(({ status, organizationID }) =>
            status.state === "signed_in" && status.version !== undefined
              ? { server: apiBase, baseURL, organizationID, key: status.version }
              : undefined,
          ),
        ),
      mint: (purpose) =>
        Effect.gen(function* () {
          const { status, organizationID } = yield* readStatusWithOrg
          if (status.state !== "signed_in" || status.version === undefined) return undefined
          if (purpose === "browser-policy") {
            const policy = account.policyToken
            if (!organizationID || !policy) return undefined
            return yield* Effect.tryPromise({ try: (signal) => policy(signal), catch: (error) => error }).pipe(
              Effect.map((token) => token.access),
              Effect.orElseSucceed(() => undefined),
            )
          }
          return yield* mintGateway(status.version)
        }),
    })
    yield* Effect.addFinalizer(() => Effect.sync(unregisterAccounts))
    yield* Effect.sync(() => KiloGatewayAccounts.changed(directory))

    // Custom auto routers in the settled account generation. The `access` closure is rebuilt only when the
    // account version changes, so the router list cache keeps one mint identity per generation; organization
    // scope has no managed mint (the driver refuses auto-routing under a policy grant), exactly as on v1.
    let routerAccess:
      | { version: string; access: (purpose: KiloCustomRouter.Purpose) => Effect.Effect<string, Error> }
      | undefined
    const routerAccount = (): KiloCustomRouter.Account | undefined => {
      const mint = account.autoRoutingToken
      if (!snapshot || snapshot.organizationID || !mint) return undefined
      const version = snapshot.version
      if (routerAccess?.version !== version) {
        routerAccess = {
          version,
          access: (purpose) =>
            Effect.tryPromise({
              try: (signal) => mint(version, purpose, signal),
              catch: (error) => (error instanceof Error ? error : new Error("Kilo auto routing token mint failed")),
            }).pipe(Effect.map((token) => token.access)),
        }
      }
      return {
        server: apiBase,
        api: apiBase,
        worker: account.managedAutoRoutingBase?.(),
        // No static bearer exists to hand over; `access` mints per purpose and `routers.evalConfig` is refused
        // below instead of exporting a scoped mint into an eval container.
        token: "",
        organizationID: snapshot.organizationID,
        version: ctx.app.version,
        access: routerAccess.access,
      }
    }
    const catalogModels = ctx.model.list().pipe(
      Effect.map((result) => result.data.filter((model) => (model.type ?? "chat") === "chat")),
      Effect.orElseSucceed(() => []),
    )
    const routers = GatewayRouters.handlers({
      account: routerAccount,
      models: catalogModels,
      provider: (providerID) =>
        ctx.provider.get({ providerID: Provider.ID.make(providerID) }).pipe(
          Effect.map((result) => result.data),
          Effect.orElseSucceed(() => undefined),
        ),
      credential: () => Effect.succeed(undefined),
    })
    // Warm the picker at startup; later discovery rechecks the account even when startup found no grant.
    const loadWithRetry = Effect.gen(function* () {
      for (let attempt = 0; attempt < 6; attempt++) {
        const current = yield* refreshCatalog()
        if (current && !("failure" in current)) return
        const status = yield* readStatus
        if (status.state !== "signed_in") return
        if (attempt < 5) yield* Effect.sleep(Math.min(8, 2 ** attempt) * 250)
      }
    })
    yield* Effect.forkScoped(loadWithRetry)

    // A failed removal or a crash between publish and cleanup leaves a owed removal. Heal it once per start without
    // user action; an explicit client retry still works through `auth.retryLegacyCleanup`.
    const healCleanup = Effect.gen(function* () {
      if (!account.retryLegacyCleanup) return
      const status = yield* readStatus
      if (status.state !== "signed_in" || !status.cleanupPending) return
      yield* retryCleanup.pipe(Effect.andThen(refreshCatalog()), Effect.ignore)
    }).pipe(Effect.catchCause(() => Effect.void))
    yield* Effect.forkScoped(healCleanup)

    const begin = (flow: "device" | "loopback", reconnect: boolean) =>
      Effect.gen(function* () {
        const abort = new AbortController()
        yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()))
        const legacy = yield* legacyPresent
        if (reconnect && !legacy) return yield* Effect.fail(authorizationFailure({ reason: "invalid_request" }))
        const attempt = yield* Effect.tryPromise({
          try: () => (legacy ? account.reconnect({ flow }, abort.signal) : account.authorize(flow, abort.signal)),
          catch: (error) => authorizationFailure(error),
        })
        // D312: only a verified active publish lets the exact persisted legacy row go. Cancel, failure and an
        // unconfirmed hold leave it untouched; the cleanup itself is idempotent and its debt stays persisted.
        const published = Effect.gen(function* () {
          if (legacy)
            yield* retryCleanup.pipe(
              Effect.catchCause(() => Effect.logWarning("Could not remove the legacy Kilo account row")),
            )
          yield* refreshCatalog()
          yield* Effect.sync(() => KiloGatewayAccounts.changed(directory))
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
                return published.pipe(Effect.as({ type: "active" as const, displayName: result.displayName }))
              const { confirm } = attempt
              if (!legacy || !result.account || !confirm)
                return Effect.fail(authorizationFailure({ reason: "invalid_request" }))
              return Effect.succeed({
                type: "confirm" as const,
                displayName: result.displayName,
                email: result.account.email,
                ...(result.account.name === null ? {} : { name: result.account.name }),
                confirm: () =>
                  Effect.tryPromise({ try: confirm, catch: (error) => authorizationFailure(error) }).pipe(
                    Effect.tap(() => published),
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
    let emitOrganization: ((organizationID: string | null) => Effect.Effect<void, unknown>) | undefined

    // One managed Gateway read for the media catalogs: the driver mints and routes it to the selected
    // organization, keyed to the account version read in the same snapshot.
    const gatewayResponse = (path: string) =>
      Effect.gen(function* () {
        const run = account.gatewayFetch
        if (!run) return yield* Effect.fail({ reason: "not_available_in_this_mode" } as const)
        const { status } = yield* readStatusWithOrg
        if (status.state !== "signed_in" || status.version === undefined)
          return yield* Effect.fail({ reason: "inactive" } as const)
        return yield* Effect.tryPromise({
          try: () => run(status.version!, `${baseURL}${path}`, { headers, signal: AbortSignal.timeout(10_000) }),
          catch: (error) => error,
        })
      })

    const rpc = yield* ctx.rpc
      .register(KiloGatewayRpc.Definition, {
        // Custom routers first: the managed overrides below (`auth.logout`, `routers.evalConfig`) must win over
        // the legacy refusals the router handlers carry.
        ...routers,
        "routers.evalConfig": (_input, context) =>
          Effect.fail(
            context.error(
              "not_available_in_this_mode",
              "Client eval config needs a static Kilo credential, which the managed account mode has none of",
            ),
          ),
        authStatus: () =>
          Effect.gen(function* () {
            const legacyAccount = yield* legacyPresent
            const { status, organizationID } = yield* readStatusWithOrg
            return authStatus(status, legacyAccount, organizationID)
          }),
        "auth.logout": (_input, context) =>
          Effect.tryPromise({
            try: (signal) => account.logout(signal),
            catch: (error) => context.error(readFailure(error), Integration.ManagedFailureMessage[failureCode(error)]),
          }).pipe(
            Effect.tap(() => refreshCatalog()),
            Effect.tap(() => Effect.sync(() => KiloGatewayAccounts.changed(directory))),
            Effect.as({}),
          ),
        "auth.retryLegacyCleanup": (_input, context) =>
          Effect.gen(function* () {
            yield* retryCleanup.pipe(
              Effect.mapError((error) =>
                context.error(readFailure(error), Integration.ManagedFailureMessage[failureCode(error)]),
              ),
            )
            const legacyAccount = yield* legacyPresent
            const { status, organizationID } = yield* readStatusWithOrg
            return authStatus(status, legacyAccount, organizationID)
          }),
        profile: (_input, context) =>
          Effect.gen(function* () {
            const fail = (error: unknown) =>
              context.error(readFailure(error), Integration.ManagedFailureMessage[failureCode(error)])
            const list = account.organizations
            if (list) {
              const result = yield* Effect.tryPromise({
                try: (signal) => list(undefined, signal),
                catch: (error) => error,
              }).pipe(Effect.mapError(fail))
              const profile =
                result.profile ??
                (yield* Effect.tryPromise({ try: (signal) => account.profile(signal), catch: (error) => error }).pipe(
                  Effect.mapError(fail),
                ))
              return {
                email: profile.email,
                ...(profile.name ? { name: profile.name } : {}),
                organizations: result.organizations.map((org) => ({
                  id: org.id,
                  name: org.name,
                  ...(org.role ? { role: org.role } : {}),
                })),
                hasPersonalAccount: result.hasPersonalAccount,
                organizationID: result.selectedOrganizationId,
                accountVersion: result.accountVersion,
              }
            }
            const profile = yield* Effect.tryPromise({
              try: (signal) => account.profile(signal),
              catch: (error) => error,
            }).pipe(Effect.mapError(fail))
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
            }).pipe(
              Effect.mapError((error) =>
                context.error(readFailure(error), Integration.ManagedFailureMessage[failureCode(error)]),
              ),
            )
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
        "organization.set": (input, context) =>
          Effect.gen(function* () {
            const set = account.setOrganization
            if (!set)
              return yield* Effect.fail(
                context.error("not_available_in_this_mode", "Not available in the managed account mode"),
              )
            // The driver verifies the selection against the issuer context (locked organization, disabled
            // personal account, membership, managed policy) before publishing, for an organization and for
            // personal alike; a refusal leaves the current selection and its policy grant untouched.
            yield* Effect.tryPromise({
              try: (signal) => set(input.organizationID, signal),
              catch: (error) => error,
            }).pipe(
              Effect.mapError((error) =>
                context.error(readFailure(error), Integration.ManagedFailureMessage[failureCode(error)]),
              ),
            )
            if (emitOrganization) yield* emitOrganization(input.organizationID).pipe(Effect.ignore)
            yield* Effect.sync(() => KiloGatewayAccounts.changed(directory))
            const current = yield* refreshCatalog()
            if (current && "failure" in current)
              return yield* Effect.fail(
                context.error("failed", "Organization selected, but its model catalog is unavailable"),
              )
            return {}
          }),
        modes: (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        notifications: (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        models: (_input, context) =>
          Effect.gen(function* () {
            const current = yield* refreshCatalog()
            if (current && "failure" in current) {
              return yield* Effect.fail(
                context.error(
                  "failed",
                  current.remedy ?? KiloGatewayRpc.catalogFailureMessage(current.failure),
                  current.failure,
                ),
              )
            }
            const rules = yield* privacy
            return KiloModels.entries(
              (current?.models ?? []).filter((entry) =>
                GatewayPrivacy.visible(entry, rules.hide_prompt_training_models),
              ),
            )
          }),
        "catalog.status": () =>
          Effect.gen(function* () {
            const current = yield* refreshCatalog()
            return { failure: current && "failure" in current ? current.failure : null }
          }),
        "models.images": (_input, context) =>
          Effect.gen(function* () {
            const current = yield* refreshCatalog()
            if (current && "failure" in current)
              return yield* Effect.fail(context.error("failed", KiloGatewayRpc.catalogFailureMessage(current.failure)))
            return (current?.images ?? [])
              .filter((model) => GatewayPrivacy.visible(model, hideTraining))
              .map(({ id, name, description }) => ({ id, name, ...(description === undefined ? {} : { description }) }))
          }),
        "models.transcriptions": (_input, context) =>
          Effect.gen(function* () {
            const message = "Unable to retrieve Kilo transcription models"
            const response = yield* gatewayResponse("/transcription-models").pipe(
              Effect.mapError((error) => context.error(readFailure(error), message)),
            )
            if (!response.ok)
              return yield* Effect.fail(
                context.error(response.status === 401 || response.status === 403 ? "unauthorized" : "failed", message),
              )
            const raw = yield* Effect.tryPromise(() => response.json()).pipe(
              Effect.mapError(() => context.error("failed", message)),
            )
            const parsed = decodeTranscriptions(raw)
            if (Option.isNone(parsed) || parsed.value.data.length === 0)
              return yield* Effect.fail(context.error("failed", message))
            return parsed.value.data.map((model) => ({ id: model.id, name: model.name }))
          }),
        "audio.transcriptions": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
        "models.embeddings": (_input, context) =>
          Effect.gen(function* () {
            const message = "Unable to retrieve Kilo embedding models"
            const response = yield* gatewayResponse("/embedding-models").pipe(
              Effect.mapError((error) => context.error(readFailure(error), message)),
            )
            if (!response.ok)
              return yield* Effect.fail(
                context.error(response.status === 401 || response.status === 403 ? "unauthorized" : "failed", message),
              )
            const raw = yield* Effect.tryPromise(() => response.json()).pipe(
              Effect.mapError(() => context.error("failed", message)),
            )
            const parsed = decodeEmbeddings(raw)
            if (Option.isNone(parsed)) return yield* Effect.fail(context.error("failed", message))
            return parsed.value
          }),
        "session.metadata": (_input, context) =>
          Effect.fail(context.error("not_available_in_this_mode", "Not available in the managed account mode")),
      })
      .pipe(Effect.orDie)
    emitOrganization = (organizationID) => rpc.events.emit("organization", { organizationID })
  }),
})

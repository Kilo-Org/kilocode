// Shared types and pure helpers of the managed Gateway plugin (`managed.ts`): the controller contract the CLI
// host injects, the catalog publication other plugins read, and the closed managed-failure mapping. Nothing
// here holds a credential; bearers exist only inside one driver call.
import { KiloCustomRouter, KiloModels, KiloStaticKey } from "@kilocode/gateway-core"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Integration } from "@opencode/schema/integration"
import { Effect, Option, Schema } from "effect"
import type { IntegrationManagedCompletion } from "@opencode/plugin/effect/integration"
import { authorizeScope } from "./anonymous"
// The legacy `server` field is a Gateway API base, which this mode has none of. Keep the field for clients that read it.
export const MANAGED_SERVER = "uts"

export interface ManagedAuthorization {
  readonly url: string
  readonly instructions: string
  readonly expiresAt?: number
  readonly complete: () => Promise<
    | { readonly displayName: string; readonly accountVersion: string; readonly confirmationRequired?: false }
    | {
        readonly displayName: string
        readonly confirmationRequired: true
        readonly account: { readonly email: string; readonly name: string | null }
      }
  >
  readonly confirm?: () => Promise<{ displayName: string; accountVersion: string }>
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

/** One coherent snapshot: status, account version, display name, and organization from the same generation. */
export type ManagedStatusSnapshot =
  | { readonly state: "signed_out"; readonly version?: null; readonly organizationID: null }
  | { readonly state: "pending"; readonly organizationID: null }
  | {
      readonly state: "signed_in"
      readonly displayName: string
      readonly version: string
      readonly organizationID: string | null
      /**
       * Who inference bills: a stable digest of the environment, subject and organization. Unlike `version`, it does
       * not change when the store rewrites the same account (token refresh, policy cache, another window's write).
       */
      readonly identity?: string
      readonly cleanupPending?: boolean
    }
  | { readonly state: "failed"; readonly reason: string; readonly organizationID: null; readonly retryAfterSeconds?: number }

export interface ManagedProfile {
  readonly email: string
  readonly name: string | null
  readonly accountVersion?: string
}

export interface ManagedBalance {
  readonly balance: number | null
  readonly isDepleted: boolean
  readonly scope?: "personal" | "organization"
  readonly accountVersion?: string
}

export interface ManagedOrganization {
  readonly id: string
  readonly name: string
  readonly role?: string
  readonly managed?: boolean
}

/** The issuer client context of an organizations snapshot, when the driver surfaces it. */
export interface ManagedClientContext {
  readonly state: {
    readonly status: string
    readonly lockedOrganizationId?: string | null
    readonly hasPersonalAccount?: boolean
    readonly lockedOrganization?: { readonly status: "available" | "access_blocked" }
  }
}

/** One issuer-context snapshot: the profile, the selectable organizations and the current selection together. */
export interface ManagedOrganizations {
  readonly accountVersion: string
  readonly profile: ManagedProfile | undefined
  readonly organizations: readonly ManagedOrganization[]
  readonly selectedOrganizationId: string | null
  /** The selected organization's name even when it is not in `organizations`. */
  readonly organizationName?: string
  /** The issuer context the snapshot was read from. */
  readonly contextStatus?: "available" | "unavailable" | "conflict" | "locked_elsewhere" | "credential_rejected"
  readonly hasPersonalAccount: boolean
  readonly lockedOrganizationId: string | null
  readonly lockedOrganization?: { readonly name: string; readonly status: "available" | "access_blocked" }
  /** The verified issuer context this snapshot was read from (the CLI driver always carries it). */
  readonly context?: ManagedClientContext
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

/** The result of one organization selection: the new selection committed, retiring an old grant may be pending. */
export interface ManagedSetOrganizationResult {
  readonly organization: string | null
  readonly accountVersion: string
  readonly revocationPending?: true
}

/** The first step of a challenge-aware switch: done at once, or the device challenge of the pending attempt. */
export type ManagedOrganizationStart =
  | { readonly status: "completed"; readonly result: ManagedSetOrganizationResult }
  | KiloGatewayRpc.OrganizationChallenge

/** The driver of the managed sign-in, injected by the CLI host (`createManagedAccount()` in the CLI account layer). */
/**
 * Set by the host when `KILO_API_KEY` replaces the managed login for the process: the key's kind and the messages
 * that name it (masked), never its value. A key run is personal, has no organization context, and its refusals
 * point at the key instead of sign-in.
 */
export interface StaticKeyInfo {
  readonly kind: "key" | "proxy" | "legacy" | "invalid"
  /** The local refusal of a legacy or invalid key. */
  readonly refused?: string
  /** The message for a Gateway refusal of the key, with the server's reason sanitized and the key redacted. */
  readonly rejected: (reason?: string) => string
}

export interface ManagedAccountController {
  readonly staticKey?: StaticKeyInfo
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
  /**
   * Status and the selected organization from one account generation. Optional in the type so a driver
   * without it keeps serving; consumers then pair `status` and `organization` with a version fence instead.
   */
  readonly statusSnapshot?: (signal?: AbortSignal) => Promise<ManagedStatusSnapshot>
  profile(signal: AbortSignal): Promise<ManagedProfile>
  balance(signal: AbortSignal): Promise<ManagedBalance>
  readonly sessionSyncPolicy?: (signal: AbortSignal) => Promise<KiloGatewayRpc.SessionSyncPolicy>
  gatewayBase(): string
  /** Whether this process must run under an organization; a sign-out or an in-window switch can end that. */
  readonly organizationRequired?: () => boolean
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
  /** The same selection, but it fails when the account is being removed or its record cannot be read. */
  readonly verifiedOrganization?: () => Promise<string | null>
  readonly organizations?: (refresh?: boolean, signal?: AbortSignal) => Promise<ManagedOrganizations>
  /**
   * Selects an organization (acquiring and publishing its policy grant) or clears the selection for `null`. The
   * driver enforces the enterprise verification (locked organization, disabled personal account, membership and
   * managed policy) for both, so this surface cannot bypass it. A committed selection whose previous grant
   * revocation is still pending reports `revocationPending` instead of throwing.
   */
  readonly setOrganization?: (
    org: string | null,
    signal?: AbortSignal,
    expectedVersion?: string,
  ) => Promise<ManagedSetOrganizationResult>
  /** Starts a switch: completes it when it needs no approval, else returns the device challenge of one attempt. */
  readonly startOrganization?: (
    org: string | null,
    expectedVersion?: string,
    options?: { flow?: "auto" | "browser" | "device" },
    signal?: AbortSignal,
  ) => Promise<ManagedOrganizationStart>
  /** Waits for the pending attempt; aborting `signal` cancels it. */
  readonly completeOrganization?: (attemptID: string, signal?: AbortSignal) => Promise<ManagedSetOrganizationResult>
  readonly cancelOrganization?: (attemptID?: string) => void
  readonly policyToken?: (signal?: AbortSignal, options?: { fresh?: boolean }) => Promise<ManagedPolicyToken>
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

/** The status half of one atomic snapshot, in the shape every status consumer already reads. */
export function snapshotStatus(snapshot: ManagedStatusSnapshot): ManagedAccountStatus {
  switch (snapshot.state) {
    case "signed_out":
      return { state: "signed_out", version: null }
    case "pending":
      return { state: "pending" }
    case "signed_in":
      return {
        state: "signed_in",
        displayName: snapshot.displayName,
        version: snapshot.version,
        ...(snapshot.cleanupPending === undefined ? {} : { cleanupPending: snapshot.cleanupPending }),
      }
    case "failed":
      return {
        state: "failed",
        reason: snapshot.reason,
        ...(snapshot.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: snapshot.retryAfterSeconds }),
      }
  }
}

/**
 * Whether this issuer-context snapshot allows the personal account: the context verified as `available`, no
 * locked organization (in any status), and a personal account exists. Anything unprovable reads as not allowed.
 */
function personalAllowed(orgs: ManagedOrganizations): boolean {
  const state = orgs.context?.state
  if (state !== undefined) {
    if (state.status !== "available") return false
    if (state.lockedOrganizationId !== undefined && state.lockedOrganizationId !== null) return false
    if (state.lockedOrganization !== undefined) return false
    if (state.hasPersonalAccount !== undefined && state.hasPersonalAccount !== true) return false
  }
  if (orgs.lockedOrganizationId !== null) return false
  if (orgs.lockedOrganization !== undefined) return false
  return orgs.hasPersonalAccount === true
}

/**
 * Why a signed-in account with no selected organization cannot use its personal account: the issuer rejected the
 * credential (a new sign-in), the issuer context could not be read for this account version (a retry), or the
 * account is locked, organization-only or personal-disabled (an organization selection, not a new sign-in).
 */
export type PersonalBlock = "rejected" | "unreadable" | "organization"

/** The block of one issuer-context snapshot for this account version, or `null` when the personal account is usable. */
export function personalBlock(found: ManagedOrganizations | undefined, version: string): PersonalBlock | null {
  if (!found || found.accountVersion !== version) return "unreadable"
  if (found.contextStatus === "credential_rejected") return "rejected"
  if (found.contextStatus !== undefined && found.contextStatus !== "available") return "unreadable"
  if (found.selectedOrganizationId === null && personalAllowed(found)) return null
  return "organization"
}

/**
 * The settled catalog failure of a blocked personal account and the remedy `models` reports. Only a rejected
 * credential reads as `unauthorized` ("Credentials rejected - sign in again"); a signed-in account that must
 * select an organization reads as `personal_unavailable`.
 */
export function blockedCatalog(block: PersonalBlock): { failure: KiloGatewayRpc.CatalogFailure; remedy: string } {
  if (block === "rejected")
    return {
      failure: { kind: "unauthorized" },
      remedy: "Kilo rejected your sign-in. Sign out of Kilo and sign in again.",
    }
  if (block === "unreadable")
    return { failure: { kind: "network" }, remedy: "Could not verify your Kilo organizations. Try again." }
  return { failure: { kind: "personal_unavailable" }, remedy: "Select your organization to use Kilo Gateway." }
}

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
export function claimCatalogPublication(location: { readonly directory: string; readonly workspaceID?: string }) {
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
export type FailureCode = Integration.ManagedFailureReason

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
  reauthorize_required: true,
  store_unavailable: true,
  not_available_in_this_mode: true,
  unavailable: true,
}

export function failureCode(error: unknown): FailureCode {
  if (typeof error === "object" && error !== null && "reason" in error) {
    const reason = error.reason
    if (typeof reason === "string" && reason in FAILURE_CODES) return reason as FailureCode
  }
  return error instanceof Error && error.name === "AbortError" ? "cancelled" : "unavailable"
}

const MAX_RETRY_AFTER_SECONDS = 600

// One allowlisted detail per organization refusal the user can act on. The wire never carries these codes from a
// driver as copy: only a key listed here maps to a sentence, so a transport string can never reach the UI.
const organizationDetails: Record<string, string> = {
  locked_organization_access_blocked: "Access to the required Kilo organization is blocked.",
  organization_locked: "This account is restricted to its required organization.",
  personal_account_disabled: "Personal account access is disabled.",
  organization_unknown: "The selected organization is no longer available.",
  policy_unavailable: "Could not verify the selected organization's policy. Try again.",
  browser_unavailable:
    "Could not open your browser to confirm the organization change. Retry or run `kilo account select-organization <id> --device`.",
  organization_access_blocked:
    "Kilo could not authorize this account for the selected organization. Use the same Kilo account in your browser and complete organization SSO if required. If it still fails, ask an organization admin to verify your access.",
}

/** The typed detail a failure carries, only when the schema allowlists it; anything else is ignored. */
function failureDetail(error: unknown): Integration.ManagedFailureDetail | undefined {
  const detail = typeof error === "object" && error !== null && "detail" in error ? error.detail : undefined
  return Schema.is(Integration.ManagedFailureDetail)(detail) ? detail : undefined
}

/**
 * The sentence for a managed failure: a refusal's allowlisted detail when it has one, else the closed reason's
 * fixed message. An unknown detail is ignored rather than shown.
 */
export function failureMessage(error: unknown): string {
  const detail = typeof error === "object" && error !== null && "detail" in error ? error.detail : undefined
  const listed =
    typeof detail === "string" && Object.hasOwn(organizationDetails, detail) ? organizationDetails[detail] : undefined
  if (listed) return listed
  const typed = failureDetail(error)
  return typed ? Integration.ManagedFailureDetailMessage[typed] : Integration.ManagedFailureMessage[failureCode(error)]
}

// The controller bounds a rate-limit hint to 1..600s; clamp again so the wire schema stays bounded whatever a driver
// reports. Other failures never carry a retry hint.
export function boundedRetryAfter(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Math.ceil(value)))
    : undefined
}

export function failureRetryAfter(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "retryAfterSeconds" in error
    ? boundedRetryAfter(error.retryAfterSeconds)
    : undefined
}

// The generic integration edge preserves this tagged failure: the typed reason (and a rate limit's bounded retry)
// survives instead of becoming the generic "managed authorization failed". The cause stays in-process.
export function authorizationFailure(error: unknown) {
  const code = failureCode(error)
  const retry = code === "rate_limited" ? boundedRetryAfter(failureRetryAfter(error)) : undefined
  const detail = code === "denied" ? failureDetail(error) : undefined
  return new Integration.ManagedFailure({
    cause: error,
    reason: code,
    ...(detail === undefined ? {} : { detail }),
    ...(retry === undefined ? {} : { retryAfterSeconds: retry }),
  })
}

export function failedStatus(reason: string, retryAfterSeconds?: number) {
  const retry = boundedRetryAfter(retryAfterSeconds)
  return { state: "failed" as const, reason, ...(retry === undefined ? {} : { retryAfterSeconds: retry }) }
}

export function authStatus(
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

/**
 * The custom-router account of one settled managed generation: no static bearer exists to hand over, so `access`
 * demand-mints one scoped token per purpose from the driver, bound to this account version. A driver refusal
 * that demands a fresh sign-in keeps its fixed remedy instead of leaking the issuer's message.
 */
export function managedRouterAccount(input: {
  readonly mint: NonNullable<ManagedAccountController["autoRoutingToken"]>
  readonly version: string
  readonly apiBase: string
  readonly worker: string | undefined
  readonly appVersion: string
}): KiloCustomRouter.Account {
  const access = (purpose: KiloCustomRouter.Purpose) =>
    Effect.tryPromise({
      try: (signal) => input.mint(input.version, purpose, signal),
      catch: (error) =>
        failureCode(error) === "reauthorize_required"
          ? new Error(Integration.ManagedFailureMessage.reauthorize_required)
          : error instanceof Error
            ? error
            : new Error("Kilo auto routing token mint failed"),
    }).pipe(Effect.map((token) => token.access))
  return {
    server: input.apiBase,
    api: input.apiBase,
    worker: input.worker,
    token: "",
    organizationID: null,
    version: input.appVersion,
    access,
  }
}

/** One catalog load: the decoded rows, or the closed failure (with its remedy when one exists). */
export type ManagedCatalogLoad =
  | { readonly models: readonly KiloModels.Model[]; readonly images: readonly KiloModels.Model[] }
  | { readonly failure: KiloGatewayRpc.CatalogFailure; readonly remedy?: string }

const catalogEnvelope = Schema.decodeUnknownOption(Schema.Struct({ data: Schema.Array(Schema.Unknown) }))

/**
 * One authorized catalog read for exactly this account version, or for the anonymous scope. A refused bearer (401/403) evicts that exact
 * mint, and an expired Gateway grant (`reauthorize_required`) surfaces its sign-in remedy instead of a
 * network failure.
 */
export async function loadManagedCatalog(
  account: ManagedAccountController,
  baseURL: string,
  headers: Record<string, string>,
  version: string,
): Promise<ManagedCatalogLoad> {
  const signal = AbortSignal.timeout(6_000)
  const request = new Request(`${baseURL}/models`, { headers, redirect: "error", signal })
  try {
    const refusal = await authorizeScope(account, version, request, signal)
    const response = await fetch(request, { redirect: "error", verbose: false, tls: { rejectUnauthorized: true } })
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        const key = account.staticKey
        // Signing in cannot help while KILO_API_KEY is set: the failure names the key, with the Gateway's reason.
        if (key)
          return {
            failure: { kind: "unauthorized", status: response.status, credential: "key" },
            remedy: key.rejected(KiloStaticKey.refusal(await response.text())),
          }
        await refusal.refuse()
        return { failure: { kind: "unauthorized", status: response.status } }
      }
      return { failure: { kind: "http", status: response.status } }
    }
    const parsed = catalogEnvelope(await response.json().catch(() => undefined))
    if (Option.isNone(parsed)) return { failure: { kind: "schema" } }
    const { models, images, decoded } = KiloModels.catalogDecode(parsed.value)
    // A nonempty payload with no decodable row is a schema failure, not an empty chat catalog.
    if (decoded === 0 && parsed.value.data.length > 0) return { failure: { kind: "schema" } }
    return { models, images }
  } catch (error) {
    if (failureCode(error) === "reauthorize_required") {
      return {
        failure: { kind: "unauthorized" },
        remedy: "Sign out of Kilo and sign in again to authorize Kilo Gateway.",
      }
    }
    return { failure: { kind: "network" } }
  }
}

/**
 * A demand-minted Gateway bearer for the credentialless consumers (indexing): the driver authorizes a
 * throwaway catalog request and only the minted bearer is read back off it. Nothing is cached.
 */
export function mintManagedGateway(
  account: ManagedAccountController,
  baseURL: string,
  headers: Record<string, string>,
  version: string,
) {
  return Effect.tryPromise(async () => {
    const request = new Request(`${baseURL}/models`, { headers, redirect: "error" })
    await account.authorizeGateway(version, request, AbortSignal.timeout(10_000))
    const authorization = request.headers.get("authorization")
    return authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : undefined
  }).pipe(Effect.orElseSucceed(() => undefined))
}

/**
 * One managed sign-in attempt (device poll or loopback listener) as the integration edge consumes it. The
 * attempt closes with the caller's scope; only a verified active publish runs `published` (the legacy row
 * removal and the catalog/registry refresh), never a cancel, a failure, or an unconfirmed hold (D312).
 */
export function beginManagedAuthorization(
  input: {
    readonly account: ManagedAccountController
    readonly legacyPresent: Effect.Effect<boolean>
    readonly published: (legacy: boolean, version: string) => Effect.Effect<void>
  },
  flow: "device" | "loopback",
  reconnect: boolean,
) {
  return Effect.gen(function* () {
    const abort = new AbortController()
    yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()))
    const legacy = yield* input.legacyPresent
    if (reconnect && !legacy) return yield* Effect.fail(authorizationFailure({ reason: "invalid_request" }))
    const attempt = yield* Effect.tryPromise({
      try: () =>
        legacy ? input.account.reconnect({ flow }, abort.signal) : input.account.authorize(flow, abort.signal),
      catch: (error) => authorizationFailure(error),
    })
    const published = (version: string) => input.published(legacy, version)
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
            return published(result.accountVersion).pipe(
              Effect.as({ type: "active" as const, displayName: result.displayName }),
            )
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
                Effect.tap((result) => published(result.accountVersion)),
                Effect.map(({ displayName }) => ({ type: "active" as const, displayName })),
              ),
          })
        }),
      ),
    }
  })
}

export const UPSTREAM_REQUEST_HEADERS = [
  "x-opencode-session-id",
  "x-opencode-parent-session-id",
  "x-opencode-project",
  "x-opencode-session",
  "x-opencode-client",
]

export const ACCOUNT_CHANGED =
  "Your active Kilo account or organization changed while this message was being sent. Send it again to continue with the current account."

export const CATALOG_FRESHNESS_MS = 5 * 60_000
export const CATALOG_RETRY_MS = 30_000

// Locations in one window share a controller but publish independent model catalogs. Evict sibling
// catalogs on commit so the next selection discovers the new identity without fetching for idle worktrees.
const catalogs = new WeakMap<ManagedAccountController, Set<Effect.Effect<void>>>()

export const registerCatalog = Effect.fnUntraced(function* (
  account: ManagedAccountController,
  invalidate: Effect.Effect<void>,
) {
  const peers = catalogs.get(account) ?? new Set<Effect.Effect<void>>()
  catalogs.set(account, peers)
  peers.add(invalidate)
  yield* Effect.addFinalizer(() => Effect.sync(() => peers.delete(invalidate)))
  return Effect.suspend(() =>
    Effect.forEach(peers, (drop) => (drop === invalidate ? Effect.void : drop), { discard: true }),
  )
})

export function transient(failure: KiloGatewayRpc.CatalogFailure) {
  if (failure.kind === "network") return true
  if (failure.kind === "http") return (failure.status ?? 0) >= 500
  return failure.kind === "unauthorized" && failure.status === 401
}

/** True when a local browser can reach a localhost OAuth callback (not SSH or headless Linux). */
export function preferBrowserSignIn(
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    !env.SSH_CONNECTION &&
    !env.SSH_CLIENT &&
    !env.SSH_TTY &&
    (platform !== "linux" || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY))
  )
}


export function orderedManagedMethods<T>(
  loopback: T,
  device: T,
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly [T, T] {
  return preferBrowserSignIn(platform, env) ? [loopback, device] : [device, loopback]
}

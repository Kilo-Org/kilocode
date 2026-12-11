// The CLI injects the active managed account; the plugin never reads or writes its stored grant.
import type { IntegrationOAuthMethodRegistration } from "@opencode/plugin/effect/integration"
import { define } from "@opencode/plugin/effect/plugin"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Integration } from "@opencode/schema/integration"
import { Session } from "@opencode/schema/session"
import { IntegrationID, IntegrationMethodID } from "@opencode/schema/integration-id"
import { Cause, Context, Effect, Exit, Option, Schema, Scope, Stream } from "effect"
import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import * as Transport from "@opencode/core/kilocode/managed-gateway-transport"
import * as GatewayPrivacy from "./privacy"
import { KiloCustomRouter, KiloErrors, KiloHeaders, KiloModels, KiloStream } from "@kilocode/gateway-core"
import { Provider } from "@opencode/schema/provider"
import { Global } from "@opencode/util/global"
import { KiloGatewayAccounts } from "./accounts"
import { GatewayIdentity } from "./identity.js"
import { GatewayRouters } from "./routers.js"
import { imageGenerationEnabled, toImageModelInfo, toModelInfo } from "./index"
import {
  authStatus,
  beginManagedAuthorization,
  claimCatalogPublication,
  failedStatus,
  failureCode,
  failureMessage,
  failureRetryAfter,
  loadManagedCatalog,
  managedRouterAccount,
  mintManagedGateway,
  personalAllowed,
  snapshotStatus,
  type ManagedAccountController,
} from "./managed-helpers"

export { managedCatalogSnapshot } from "./managed-helpers"
export type {
  GatewayRefusal,
  ManagedAccountController,
  ManagedAccountStatus,
  ManagedAuthorization,
  ManagedBalance,
  ManagedCatalogSnapshot,
  ManagedOrganization,
  ManagedOrganizations,
  ManagedPolicyToken,
  ManagedProfile,
  ManagedSetOrganizationResult,
  ManagedStatusSnapshot,
} from "./managed-helpers"

const id = IntegrationID.make("kilo")
const providerID = Provider.ID.make("kilo")
// The existing Gateway device method keeps its stable ID; the browser (loopback PKCE) sign-in is an explicit partner
// method, so a client that knows only the device method keeps working.
const deviceMethodID = IntegrationMethodID.make("device")
const loopbackMethodID = IntegrationMethodID.make("loopback")
// Upstream OpenCode request identity. The Gateway attributes through the X-KILOCODE-* headers, so these are removed at
// the last boundary and replaced by the Kilo request identity.
const UPSTREAM_REQUEST_HEADERS = [
  "x-opencode-session-id",
  "x-opencode-parent-session-id",
  "x-opencode-project",
  "x-opencode-session",
  "x-opencode-client",
]

export class ManagedAccount extends Context.Service<ManagedAccount, ManagedAccountController>()(
  "@kilocode/kilo-plugin/ManagedAccount",
) {}

// A turn is prepared for one billing identity (account and organization). Sending it under another would bill and
// expose the prompt to the wrong account, so the send stops and asks for a resend instead.
const ACCOUNT_CHANGED =
  "Your active Kilo account or organization changed while this message was being sent. Send it again to continue with the current account."
// A successful catalog is re-read after this long even for the same identity, so a receiver that was briefly
// unreachable or returned an empty payload recovers without a sign-out. Until then, and while a refresh is failing,
// the warm catalog keeps serving.
const CATALOG_FRESHNESS_MS = 5 * 60_000
// After a failed background refresh, the warm catalog serves this long before the next refresh attempt.
const CATALOG_RETRY_MS = 30_000

// A failure worth one immediate retry: the network blipped, the Gateway answered 5xx, or a refused bearer was just
// evicted (401) and the next mint is fresh.
function transient(failure: KiloGatewayRpc.CatalogFailure) {
  if (failure.kind === "network") return true
  if (failure.kind === "http") return (failure.status ?? 0) >= 500
  return failure.kind === "unauthorized" && failure.status === 401
}

const decodeTranscriptions = Schema.decodeUnknownOption(
  Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })) }),
)
const decodeEmbeddings = Schema.decodeUnknownOption(KiloModels.EmbeddingCatalog)

export const KiloManagedGatewayPlugin = define<ManagedAccount | Global.Service | Scope.Scope>({
  id: "kilocode.gateway.managed",
  effect: Effect.fn(function* (ctx) {
    const account = yield* ManagedAccount
    const global = yield* Global.Service
    const scope = yield* Scope.Scope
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
    const identity = GatewayIdentity.make(directory, global.data)
    const apiBase = account.managedApiBase?.() ?? account.gatewayBase()
    // The selected organization from the driver's store read; mints nothing and never fails a status read.
    const readOrganization: Effect.Effect<string | null> = account.organization
      ? Effect.tryPromise({ try: () => account.organization!(), catch: (error) => error }).pipe(
          Effect.orElseSucceed(() => null),
        )
      : Effect.succeed(null)
    // Status and organization from one account generation. The CLI driver answers both from a single atomic
    // snapshot; a driver without one (a test fake) is read with a version fence instead: a switch bumps the
    // account version, so when the version moved between the two reads the organization is read again rather
    // than pairing a stale selection with the new version (no TOCTOU snapshot).
    const readSnapshot = account.statusSnapshot
      ? Effect.tryPromise({ try: (signal) => account.statusSnapshot!(signal), catch: (error) => error }).pipe(
          Effect.catch((error) =>
            Effect.succeed({
              state: "failed" as const,
              reason: failureCode(error),
              organizationID: null,
              ...(failureRetryAfter(error) === undefined ? {} : { retryAfterSeconds: failureRetryAfter(error) }),
            }),
          ),
        )
      : undefined
    // `identity` is who inference bills. A driver without a snapshot identity (a test fake) falls back to the
    // version, which fences on every store write as before.
    const readStatusWithOrg = Effect.gen(function* () {
      if (readSnapshot) {
        const snap = yield* readSnapshot
        return {
          status: snapshotStatus(snap),
          organizationID: snap.organizationID,
          identity: snap.state === "signed_in" ? (snap.identity ?? snap.version) : undefined,
        }
      }
      const status = yield* readStatus
      if (status.state !== "signed_in" || status.version === undefined)
        return { status, organizationID: null as string | null, identity: undefined }
      const organizationID = yield* readOrganization
      const again = yield* readStatus
      if (again.state === "signed_in" && again.version === status.version)
        return { status, organizationID, identity: status.version }
      if (again.state !== "signed_in") return { status: again, organizationID: null as string | null, identity: undefined }
      return { status: again, organizationID: yield* readOrganization, identity: again.version }
    })

    // A signed-in personal selection (`organizationID === null`) is usable only while the issuer context
    // verifies it: a locked, access-blocked, or org-only account fails closed until its required organization
    // is selected. A driver without `organizations` carries no such context and keeps serving (test fakes);
    // a driver that has it but cannot answer fails closed. The verdict is cached briefly per account version
    // because the catalog owner re-reads it on the inference path.
    let eligibility: { version: string; allowed: boolean; checkedAt: number } | undefined
    const personalEligible = (version: string) =>
      Effect.gen(function* () {
        const list = account.organizations
        if (!list) return true
        if (eligibility?.version === version && Date.now() - eligibility.checkedAt < 30_000) return eligibility.allowed
        const found = yield* Effect.tryPromise({
          try: (signal) => list(undefined, signal),
          catch: (error) => error,
        }).pipe(Effect.option)
        const allowed =
          Option.isSome(found) &&
          found.value.accountVersion === version &&
          found.value.selectedOrganizationId === null &&
          personalAllowed(found.value)
        eligibility = { version, allowed, checkedAt: Date.now() }
        return allowed
      })
    const usablePersonal = (version: string, organizationID: string | null) =>
      organizationID !== null ? Effect.succeed(true) : personalEligible(version)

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
          identity: string
          organizationID: string | null
          models: readonly KiloModels.Model[]
          images: readonly KiloModels.Model[]
          fetchedAt: number
        }
      | { failure: KiloGatewayRpc.CatalogFailure; remedy?: string }
    let catalog: Catalog | undefined
    let pending: { identity: string; result: Promise<Catalog> } | undefined
    let retryAt = 0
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

    const loadCatalog = async (version: string, identity: string, organizationID: string | null): Promise<Catalog> => {
      const first = await loadManagedCatalog(account, baseURL, headers, version)
      if (!("failure" in first) || !transient(first.failure))
        return "failure" in first ? first : { version, identity, organizationID, ...first, fetchedAt: Date.now() }
      // Mint the retry under the live version: the store may have rewritten the same account meanwhile. Another
      // identity (even one that switched back since) keeps the first failure, so its models never land under this one.
      const live = await Effect.runPromise(readStatusWithOrg)
      if (live.identity !== identity || live.status.state !== "signed_in" || live.status.version === undefined)
        return first
      const next = live.status.version
      const loaded = await loadManagedCatalog(account, baseURL, headers, next)
      return "failure" in loaded ? loaded : { version: next, identity, organizationID, ...loaded, fetchedAt: Date.now() }
    }

    // The settled-empty paths of the catalog owner, kept out of `refreshCatalog` so its decision shape stays
    // readable: signed out drops everything, a blocked personal account settles on its remedy failure.
    const dropCatalog = Effect.gen(function* () {
      snapshot = undefined
      const changed = catalog !== undefined || pending !== undefined
      pending = undefined
      catalog = undefined
      publish(undefined)
      if (changed) yield* ctx.provider.reload()
      return undefined
    })
    const blockCatalog = Effect.gen(function* () {
      snapshot = undefined
      pending = undefined
      const blocked: Catalog = {
        failure: { kind: "unauthorized" },
        remedy: "Select your organization to use Kilo Gateway.",
      }
      const changed = !(catalog && "failure" in catalog && catalog.remedy === blocked.remedy)
      catalog = blocked
      publish(undefined)
      if (changed) yield* ctx.provider.reload()
      return blocked
    })
    const readFlags = Effect.gen(function* () {
      return {
        hide: (yield* privacy).hide_prompt_training_models,
        images: imageGenerationEnabled(yield* config.value.entries()),
      }
    })
    const reuseFresh = (found: Extract<Catalog, { version: string }>) =>
      Effect.gen(function* () {
        const flags = yield* readFlags
        if (hideTraining !== flags.hide || imageGeneration !== flags.images) {
          hideTraining = flags.hide
          imageGeneration = flags.images
          publish(found)
          yield* ctx.provider.reload()
        }
        return found
      })

    // One shared load per identity. The result settles only if the same identity is still signed in; a failed
    // refresh never replaces a catalog that identity already has.
    const loadFor = Effect.fnUntraced(function* (version: string, identity: string, organizationID: string | null) {
      const wanted =
        pending?.identity === identity
          ? pending
          : {
              identity,
              result: loadCatalog(version, identity, organizationID).catch(
                (): Catalog => ({ failure: { kind: "network" } }),
              ),
            }
      pending = wanted
      // A load that fails here must not stay pending, or the warm catalog would never revalidate again. An interrupted
      // caller (a foreground timeout) leaves it pending, so the next caller joins the same request.
      const settle = Effect.gen(function* () {
        const result = yield* Effect.promise(() => wanted.result)
        if (pending !== wanted) return catalog
        const current = yield* readStatusWithOrg
        const flags = yield* readFlags
        if (pending !== wanted) return catalog
        pending = undefined
        if (
          current.status.state !== "signed_in" ||
          current.status.version === undefined ||
          current.identity !== identity ||
          !(yield* usablePersonal(current.status.version, organizationID))
        ) {
          catalog = undefined
          publish(undefined)
          yield* ctx.provider.reload()
          return undefined
        }
        // A transient refresh failure keeps the warm catalog; a refusal or a malformed answer replaces it.
        if (
          "failure" in result &&
          transient(result.failure) &&
          catalog &&
          "identity" in catalog &&
          catalog.identity === identity
        ) {
          retryAt = Date.now() + CATALOG_RETRY_MS
          return catalog
        }
        hideTraining = flags.hide
        imageGeneration = flags.images
        catalog = "failure" in result ? result : { ...result, version: current.status.version }
        publish(catalog)
        yield* ctx.provider.reload()
        return catalog
      })
      return yield* settle.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (pending === wanted && Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) pending = undefined
          }),
        ),
      )
    })

    const refreshCatalog = Effect.fnUntraced(function* () {
      const { status, organizationID, identity } = yield* readStatusWithOrg
      if (status.state !== "signed_in" || status.version === undefined || identity === undefined)
        return yield* dropCatalog
      const version = status.version
      // Locked or org-only personal: no catalog, no inference snapshot, until the required organization is
      // selected. The failure carries the remedy so `models` and `catalog.status` can say what to do.
      if (!(yield* usablePersonal(version, organizationID))) return yield* blockCatalog
      snapshot = { version, organizationID }
      if (!catalog || !("identity" in catalog) || catalog.identity !== identity)
        return yield* loadFor(version, identity, organizationID)
      // A store rewrite of the same identity (token refresh, policy cache, another window) moves only the version
      // the next mint must name; the models and their identity stamps stay.
      if (catalog.version !== version) catalog = { ...catalog, version }
      const now = Date.now()
      // Stale: answer from the warm catalog now and revalidate behind it.
      if (now - catalog.fetchedAt >= CATALOG_FRESHNESS_MS && now >= retryAt && !pending)
        yield* Effect.forkIn(loadFor(version, identity, organizationID), scope)
      return yield* reuseFresh(catalog)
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
          // The send boundary compares this stamp with the live identity, never with the store version.
          ...models.map((model) => toModelInfo(model, baseURL, headers, true, current.identity)),
          ...images.map((model) => toImageModelInfo(model, baseURL, headers, current.identity)),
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
          // The model carries the identity it was published for (the `accountVersion` setting). A store rewrite of
          // the same account and organization keeps that identity; another account or organization never gets the turn.
          const prepared = input.accountVersion
          if (prepared === undefined || current.identity !== prepared) throw new Error(ACCOUNT_CHANGED)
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
          const [projectID, machineID] = yield* Effect.all([identity.projectID, identity.machineID], {
            concurrency: 2,
          })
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
              projectID,
              machineID,
              // The Gateway picks an organization's per-mode Auto route by the agent.
              mode: input.agent,
            }),
          ))
            authorization.headers.set(name, value)
          if (session) authorization.headers.set("x-kilo-session", session)
          const authorize = (version: string) =>
            Effect.tryPromise((signal) => account.authorizeGateway(version, authorization, signal))
          const refusal = yield* authorize(current.version).pipe(
            // The store can rewrite the same identity between the catalog read and the mint: mint once more under
            // the live version. Any other refusal stands.
            Effect.catch((error) =>
              Effect.gen(function* () {
                const next = yield* refreshCatalog()
                if (!next || !("identity" in next) || next.identity !== prepared) throw new Error(ACCOUNT_CHANGED)
                if (next.version === current.version) return yield* Effect.fail(error)
                return yield* authorize(next.version)
              }),
            ),
            Effect.orDie,
          )
          const settled = catalog
          if (!settled || !("identity" in settled) || settled.identity !== prepared) throw new Error(ACCOUNT_CHANGED)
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

    // The managed registrant of the account registry: identity without a bearer (`key` is the account version,
    // never a token), bearers demand-minted per purpose. Registering is what moves Pages and the browser policy
    // out of `starting` for a managed account; `changed` fires once per settled sign-in, sign-out and switch.
    const unregisterAccounts = KiloGatewayAccounts.register(directory, {
      managed: true,
      read: () =>
        Effect.gen(function* () {
          const { status, organizationID } = yield* readStatusWithOrg
          if (status.state !== "signed_in" || status.version === undefined) return undefined
          // A locked or org-only personal account is not a usable identity for any consumer yet.
          if (!(yield* usablePersonal(status.version, organizationID))) return undefined
          return { server: apiBase, baseURL, organizationID, key: status.version, managed: true }
        }),
      // A mint never outlives the identity the consumer read: a mismatched `expected` (account version or
      // organization) answers `undefined` before anything is minted, and a policy mint is verified against
      // that same identity when it lands.
      mint: (purpose, expected) =>
        Effect.gen(function* () {
          // Pages exchanges its bearer for a resource token at the Kilo API; a Gateway inference bearer must
          // never be forwarded there, and the managed driver mints no Pages audience.
          if (purpose === "pages") return undefined
          const { status, organizationID } = yield* readStatusWithOrg
          if (status.state !== "signed_in" || status.version === undefined) return undefined
          const version = status.version
          if (expected && (expected.key !== version || expected.organizationID !== organizationID)) return undefined
          if (!(yield* usablePersonal(version, organizationID))) return undefined
          if (purpose === "browser-policy") {
            const policy = account.policyToken
            if (!organizationID || !policy) return undefined
            const token = yield* Effect.tryPromise({
              try: (signal) => policy(signal),
              catch: (error) => error,
            }).pipe(Effect.option)
            if (Option.isNone(token)) return undefined
            const minted = token.value
            if (minted.organization !== organizationID || minted.accountVersion !== version) return undefined
            if (expected && (minted.organization !== expected.organizationID || minted.accountVersion !== expected.key))
              return undefined
            return minted.access
          }
          return yield* mintManagedGateway(account, baseURL, headers, version)
        }),
    })
    yield* Effect.addFinalizer(() => Effect.sync(unregisterAccounts))
    yield* Effect.sync(() => KiloGatewayAccounts.changed(directory))

    // Custom auto routers in the settled account generation. The account object is rebuilt only when the
    // account version changes, so the router list cache keeps one mint identity per generation; organization
    // scope has no managed mint (the driver refuses auto-routing under a policy grant), exactly as on v1. A
    // blocked personal account never settles a snapshot, so it has no router account either.
    let settledRouter: { version: string; account: KiloCustomRouter.Account } | undefined
    const routerAccount = (): KiloCustomRouter.Account | undefined => {
      const mint = account.autoRoutingToken
      if (!snapshot || snapshot.organizationID || !mint) return undefined
      const version = snapshot.version
      if (settledRouter?.version !== version) {
        settledRouter = {
          version,
          account: managedRouterAccount({
            mint,
            version,
            apiBase,
            worker: account.managedAutoRoutingBase?.(),
            appVersion: ctx.app.version,
          }),
        }
      }
      return settledRouter.account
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
    // Dispatch managed custom-router decisions during inference, as the legacy Gateway does: without this
    // hook a router registered through `routers.add` would never execute. The decision worker is reached
    // through the managed `access("decide")` mint of the settled account generation.
    yield* GatewayRouters.hook(ctx.session, {
      account: routerAccount,
      models: catalogModels,
      machineID: identity.machineID,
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
    // Start at the fork point, not when the parent fiber next yields: a lazy start let the first warm-up read land
    // after the first client request, so its backoff retried a failure that request had already met.
    yield* loadWithRetry.pipe(Effect.forkScoped({ startImmediately: true }))

    // A failed removal or a crash between publish and cleanup leaves a owed removal. Heal it once per start without
    // user action; an explicit client retry still works through `auth.retryLegacyCleanup`.
    const healCleanup = Effect.gen(function* () {
      if (!account.retryLegacyCleanup) return
      const status = yield* readStatus
      if (status.state !== "signed_in" || !status.cleanupPending) return
      yield* retryCleanup.pipe(Effect.andThen(refreshCatalog()), Effect.ignore)
    }).pipe(Effect.catchCause(() => Effect.void))
    yield* Effect.forkScoped(healCleanup)

    // D312: only a verified active publish lets the exact persisted legacy row go; the cleanup itself is
    // idempotent and its debt stays persisted until the removal succeeds. A legacy publish also marks its new
    // generation as a Reconnect, so clients keep the confirmed account instead of offering the picker again.
    let reconnectedVersion: string | undefined
    const published = (legacy: boolean, version: string) =>
      Effect.gen(function* () {
        if (legacy)
          yield* retryCleanup.pipe(
            Effect.catchCause(() => Effect.logWarning("Could not remove the legacy Kilo account row")),
          )
        yield* refreshCatalog()
        yield* Effect.sync(() => KiloGatewayAccounts.changed(directory))
        // The driver reports the exact generation its publish wrote; a later store read could belong to a switch.
        reconnectedVersion = legacy ? version : undefined
      })
    const begin = (flow: "device" | "loopback", reconnect: boolean) =>
      beginManagedAuthorization({ account, legacyPresent, published }, flow, reconnect)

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

    // A signed-out controller answers `inactive` and an expired Gateway grant answers `reauthorize_required`:
    // both are authorization failures with their own fixed message. A destination that refuses UTS is a typed
    // unavailable; every other closed failure (store, issuer, revocation) is a real failure.
    const readFailure = (error: unknown) => {
      const code = failureCode(error)
      return code === "not_available_in_this_mode"
        ? ("not_available_in_this_mode" as const)
        : code === "inactive" || code === "reauthorize_required"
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
        const { status, organizationID } = yield* readStatusWithOrg
        if (status.state !== "signed_in" || status.version === undefined)
          return yield* Effect.fail({ reason: "inactive" } as const)
        if (!(yield* usablePersonal(status.version, organizationID)))
          return yield* Effect.fail({ reason: "inactive" } as const)
        return yield* Effect.tryPromise({
          try: () => run(status.version!, `${baseURL}${path}`, { headers, signal: AbortSignal.timeout(10_000) }),
          catch: (error) => error,
        })
      })

    // The JSON body of one media catalog read, with the closed RPC failure of the read attached to the
    // caller's constant message; each catalog handler only decodes its own shape from here.
    type MediaFailure = { kind: "failed" | "unauthorized" | "not_available_in_this_mode"; message: string }
    const mediaJson = (path: string, message: string) =>
      Effect.gen(function* () {
        const response = yield* gatewayResponse(path).pipe(
          Effect.mapError((error): MediaFailure => ({ kind: readFailure(error), message })),
        )
        if (!response.ok)
          return yield* Effect.fail<MediaFailure>({
            kind: response.status === 401 || response.status === 403 ? "unauthorized" : "failed",
            message,
          })
        return yield* Effect.tryPromise(() => response.json()).pipe(
          Effect.mapError((): MediaFailure => ({ kind: "failed", message })),
        )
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
            const current = authStatus(status, legacyAccount, organizationID)
            if (status.state !== "signed_in" || status.version === undefined || status.version !== reconnectedVersion)
              return current
            return { ...current, uts: { ...status, reconnected: true } }
          }),
        "auth.logout": (_input, context) =>
          Effect.tryPromise({
            try: (signal) => account.logout(signal),
            catch: (error) => {
              const code = readFailure(error)
              const message = Integration.ManagedFailureMessage[failureCode(error)]
              if (code === "not_available_in_this_mode") return context.error("not_available_in_this_mode", message)
              if (code === "unauthorized") return context.error("unauthorized", message)
              return context.error("failed", message)
            },
          }).pipe(
            Effect.tap(() => refreshCatalog()),
            Effect.tap(() => Effect.sync(() => KiloGatewayAccounts.changed(directory))),
            Effect.tap(() =>
              Effect.sync(() => {
                reconnectedVersion = undefined
              }),
            ),
            Effect.as({}),
          ),
        "auth.retryLegacyCleanup": (_input, context) =>
          Effect.gen(function* () {
            yield* retryCleanup.pipe(
              Effect.mapError((error) => {
                const code = readFailure(error)
                const message = Integration.ManagedFailureMessage[failureCode(error)]
                if (code === "not_available_in_this_mode") return context.error("not_available_in_this_mode", message)
                if (code === "unauthorized") return context.error("unauthorized", message)
                return context.error("failed", message)
              }),
            )
            const legacyAccount = yield* legacyPresent
            const { status, organizationID } = yield* readStatusWithOrg
            return authStatus(status, legacyAccount, organizationID)
          }),
        profile: (_input, context) =>
          Effect.gen(function* () {
            const fail = (error: unknown) => {
              const code = readFailure(error)
              const message = Integration.ManagedFailureMessage[failureCode(error)]
              if (code === "not_available_in_this_mode") return context.error("not_available_in_this_mode", message)
              if (code === "unauthorized") return context.error("unauthorized", message)
              return context.error("failed", message)
            }
            const list = account.organizations
            if (list) {
              const result = yield* Effect.tryPromise({
                try: (signal) => list(undefined, signal),
                catch: (error) => error,
              }).pipe(Effect.mapError(fail))
              // The organizations snapshot already carries the profile from the same account generation. A
              // fallback profile read (a driver that omits it) must prove it still belongs to that generation:
              // a switch in between would pair a new profile with the old organization list.
              const profile =
                result.profile ??
                (yield* Effect.tryPromise({ try: (signal) => account.profile(signal), catch: (error) => error }).pipe(
                  Effect.flatMap((found) =>
                    found.accountVersion === result.accountVersion
                      ? Effect.succeed(found)
                      : Effect.fail<unknown>({ reason: "account_mismatch" }),
                  ),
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
                ...(result.organizationName ? { organizationName: result.organizationName } : {}),
                ...(result.contextStatus ? { contextStatus: result.contextStatus } : {}),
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
              Effect.mapError((error) => {
                const code = readFailure(error)
                const message = Integration.ManagedFailureMessage[failureCode(error)]
                if (code === "not_available_in_this_mode") return context.error("not_available_in_this_mode", message)
                if (code === "unauthorized") return context.error("unauthorized", message)
                return context.error("failed", message)
              }),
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
            // personal alike; a refusal leaves the current selection and its policy grant untouched. The account
            // version travels with the mutation, so the check and the write share one store snapshot.
            const baselineVersion =
              input.accountVersion ??
              (yield* readStatusWithOrg.pipe(
                Effect.option,
                Effect.map((before) =>
                  Option.isSome(before) && before.value.status.state === "signed_in"
                    ? before.value.status.version
                    : undefined,
                ),
              ))
            const notifyCommitted = Effect.gen(function* () {
              eligibility = undefined
              if (emitOrganization) yield* emitOrganization(input.organizationID).pipe(Effect.ignore)
              yield* Effect.sync(() => KiloGatewayAccounts.changed(directory))
            })
            const { settled, current } = yield* Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const done = yield* restore(
                  Effect.tryPromise({
                    try: (signal) => set(input.organizationID, signal, input.accountVersion),
                    catch: (error) => error,
                  }),
                ).pipe(
                  Effect.onInterrupt(() =>
                    Effect.gen(function* () {
                      // If cancellation raced right after a durable commit, still publish the committed change.
                      if (baselineVersion === undefined) return
                      const live = yield* readStatusWithOrg.pipe(Effect.option)
                      if (Option.isNone(live) || live.value.status.state !== "signed_in") return
                      if (
                        live.value.organizationID !== input.organizationID ||
                        live.value.status.version === baselineVersion
                      )
                        return
                      yield* notifyCommitted
                      yield* refreshCatalog().pipe(Effect.timeoutOption("3 seconds"), Effect.ignore)
                    }),
                  ),
                  Effect.mapError((error) => {
                    const code = readFailure(error)
                    const message = failureMessage(error)
                    if (failureCode(error) === "account_mismatch")
                      return context.error("failed", message, { reason: "account_mismatch" })
                    if (code === "not_available_in_this_mode") return context.error("not_available_in_this_mode", message)
                    if (code === "unauthorized") return context.error("unauthorized", message)
                    return context.error("failed", message)
                  }),
                )
                // The selection committed durably even when retiring the previous policy grant is still pending:
                // consumers move to the new organization first, and only then is the pending revocation surfaced.
                yield* notifyCommitted
                const refreshed = yield* restore(refreshCatalog())
                return { settled: done, current: refreshed }
              }),
            )
            if (settled.revocationPending === true)
              return yield* Effect.fail(
                context.error("failed", Integration.ManagedFailureMessage.revocation_pending, {
                  committed: true,
                  accountVersion: settled.accountVersion,
                }),
              )
            if (current && "failure" in current)
              return yield* Effect.fail(
                context.error("failed", "Organization selected, but its model catalog is unavailable", {
                  committed: true,
                  accountVersion: settled.accountVersion,
                }),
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
            const raw = yield* mediaJson("/transcription-models", message).pipe(
              Effect.mapError((error) => context.error(error.kind, error.message)),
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
            const raw = yield* mediaJson("/embedding-models", message).pipe(
              Effect.mapError((error) => context.error(error.kind, error.message)),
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

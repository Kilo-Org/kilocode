import { ProviderAuth } from "@/provider/auth"
import { Config } from "@/config/config"
import { ModelsDev } from "@opencode-ai/core/models-dev"
import { Provider } from "@/provider/provider"

import { mapValues, pickBy } from "remeda" // kilocode_change
import { ModelCache } from "@/provider/model-cache" // kilocode_change
import {
  disposeAllInstancesAfterProviderAuthCallback,
  invalidatePresence,
} from "@/kilocode/server/provider-auth-lifecycle" // kilocode_change
import { providerMetadata } from "@/kilocode/provider/metadata" // kilocode_change
import { filterPromptTrainingModels } from "@/kilocode/provider/model-filter" // kilocode_change
import { overlay as overlayAnacondaDesktop } from "@/kilocode/anaconda-desktop/provider" // kilocode_change
import { overlay as overlayTinker } from "@/kilocode/tinker/provider" // kilocode_change
import { overlay as overlayNeuroRouters } from "@/kilocode/neurorouters/provider" // kilocode_change
import { isKiloAuthKey } from "@opencode-ai/core/kilocode/account-key" // kilocode_change
import { managedAccountOperation } from "@/kilocode/account/http" // kilocode_change
import { isLocalAccountPeer } from "@/kilocode/account/local-peer" // kilocode_change
import { ManagedAccountApiError } from "@/kilocode/account/wire" // kilocode_change
import { failureReasonForError, trackClientFlowFailure } from "@/kilocode/client-flow-telemetry" // kilocode_change
import { Effect, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi" // kilocode_change
import { InstanceHttpApi } from "../api"
// kilocode_change start
import {
  OAuthAuthorizeInput,
  OAuthCallbackInput,
  ProviderAuthApiError,
  type KiloAuthorizeRateLimited,
} from "../groups/provider"
// kilocode_change end
import { ProviderV2 } from "@opencode-ai/core/provider"

// kilocode_change start
function mapProviderAuthError<A, R>(self: Effect.Effect<A, ProviderAuth.Error, R>) {
  return self.pipe(
    Effect.mapError((error) => {
      if (error instanceof ProviderAuth.OauthMissing) {
        return new ProviderAuthApiError({ name: error._tag, data: { providerID: error.providerID } })
      }
      if (error instanceof ProviderAuth.OauthCodeMissing) {
        return new ProviderAuthApiError({ name: error._tag, data: { providerID: error.providerID } })
      }
      if (error instanceof ProviderAuth.OauthCallbackFailed) {
        return new ProviderAuthApiError({ name: error._tag, data: {} })
      }
      if (error instanceof ProviderAuth.ValidationFailed) {
        return new ProviderAuthApiError({ name: error._tag, data: { field: error.field, message: error.message } })
      }
      return new ProviderAuthApiError({ name: "BadRequest", data: { message: error.message } }) // kilocode_change
    }),
  )
}

export const providerHandlers = HttpApiBuilder.group(InstanceHttpApi, "provider", (handlers) =>
  Effect.gen(function* () {
    const cfg = yield* Config.Service
    const provider = yield* Provider.Service
    const svc = yield* ProviderAuth.Service
    const cache = yield* ModelCache.Service // kilocode_change

    const list = Effect.fn("ProviderHttpApi.list")(function* () {
      const config = yield* cfg.get()
      // kilocode_change start
      const all = overlayNeuroRouters(
        overlayTinker(overlayAnacondaDesktop(yield* ModelsDev.Service.use((s) => s.get()))),
      )
      // kilocode_change end
      const disabled = new Set(config.disabled_providers ?? [])
      const enabled = config.enabled_providers ? new Set(config.enabled_providers) : undefined
      const allowed = (id: string) => (enabled ? enabled.has(id) : true) && !disabled.has(id) // kilocode_change
      const filtered: Record<string, (typeof all)[string]> = {}
      for (const [key, value] of Object.entries(all)) {
        if (allowed(key)) filtered[key] = value // kilocode_change
      }
      const connected = yield* provider.list()
      // kilocode_change start - Kilo models come exclusively from Provider.Service (managed or anonymous Gateway), never raw models.dev
      delete filtered.kilo
      const providers = filterPromptTrainingModels(
        Object.assign(
          mapValues(filtered, (item) => Provider.fromModelsDevProvider(item)),
          connected,
        ),
        config.hide_prompt_training_models === true,
      )
      // kilocode_change end
      // kilocode_change start
      const failed = yield* cache.failedProviders()
      // Note: connected only contains providers with non-empty models after Provider.Service.list(),
      // so failed must be checked explicitly for providers whose fetch returned an error.
      const failedSet = new Set(failed)
      const kilo = allowed("kilo") && !("kilo" in connected) ? Provider.kiloFailure(connected) : undefined
      if (kilo) failedSet.add("kilo")
      const validProviders = pickBy(
        providers,
        (item, id) => Object.keys(item.models).length > 0 || id in connected || failedSet.has(id),
      )
      // A failed provider can be entirely absent from `providers` (e.g. Kilo's raw models.dev
      // entry is deleted above, and `Provider.Service.list()` drops zero-model entries).
      // `pickBy` only filters existing keys, so without this, `failedSet` has no row left to
      // attach a reason to — the client gets `failed: ["kilo"]` but no entry in `all` to render
      // it against. Synthesize a models-less placeholder instead, only for providers not excluded
      // by config; it is never sourced from the raw catalog, so the public models.dev model list
      // cannot leak through it.
      for (const id of failedSet) {
        if (id in validProviders || !allowed(id)) continue
        validProviders[id] = {
          id: ProviderV2.ID.make(id),
          name: all[id]?.name ?? (id === "kilo" ? "Kilo Gateway" : id),
          source: "api",
          env: [],
          options: {},
          models: {},
        }
      }
      const failures: Provider.Failure[] = []
      for (const id of failedSet) {
        const failure = id === "kilo" && kilo ? kilo : yield* cache.getFailure(id)
        failures.push({
          providerID: id,
          kind: failure?.kind ?? "http",
          ...(failure?.status == null ? {} : { status: failure.status }),
        })
      }
      const defaults = Provider.defaultModelIDs(pickBy(validProviders, (item) => Object.keys(item.models).length > 0))
      return {
        all: Object.values(validProviders).map((item) => ({
          ...Provider.toPublicInfo(item),
          metadata: providerMetadata(item.id),
        })), // kilocode_change
        default: defaults,
        connected: Object.keys(connected),
        failed: [...failedSet],
        failures,
      }
      // kilocode_change end
    })

    const auth = Effect.fn("ProviderHttpApi.auth")(function* () {
      return yield* svc.methods()
    })

    const authorize = Effect.fn("ProviderHttpApi.authorize")(function* (ctx: {
      params: { providerID: ProviderV2.ID }
      payload: ProviderAuth.AuthorizeInput
    }) {
      return yield* mapProviderAuthError(
        svc.authorize({
          providerID: ctx.params.providerID,
          method: ctx.payload.method,
          inputs: ctx.payload.inputs,
        }),
      )
    })

    const authorizeRaw = Effect.fn("ProviderHttpApi.authorizeRaw")(function* (ctx: {
      params: { providerID: ProviderV2.ID }
      request: HttpServerRequest.HttpServerRequest
    }) {
      const body = yield* Effect.orDie(ctx.request.text)
      // kilocode_change start
      if (isKiloAuthKey(ctx.params.providerID)) {
        // Enrollment, cancellation and confirmation all act on the server host's credential store,
        // so only a loopback peer may start one; a remote or port-forwarded attach must sign in there.
        if (!isLocalAccountPeer(ctx.request)) {
          return yield* new ProviderAuthApiError({ name: "BadRequest", data: { reason: "not_available_in_this_mode" } })
        }
        const payload = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(OAuthAuthorizeInput))(body).pipe(
          Effect.mapError(() => new ProviderAuthApiError({ name: "BadRequest", data: { reason: "invalid_request" } })),
        )
        if (payload.method !== 0 || Object.keys(payload.inputs ?? {}).length > 0) {
          return yield* new ProviderAuthApiError({ name: "BadRequest", data: { reason: "invalid_request" } })
        }
        const start =
          payload.reconnect === true
            ? managedAccountOperation((account) => account.reconnect(payload.flow ?? "device"))
            : managedAccountOperation((account) => account.start(payload.flow ?? "device"))
        return yield* start.pipe(
          Effect.map((result) => HttpServerResponse.jsonUnsafe(result)),
          Effect.catch((error) => {
            trackClientFlowFailure(
              "sign_in",
              failureReasonForError(error.error),
              error.error === "rate_limited" ? 429 : 400,
            )
            const seconds = error.retryAfterSeconds
            if (error.error === "rate_limited" && seconds !== undefined) {
              const body = {
                name: "BadRequest",
                data: { reason: "rate_limited", retryAfterSeconds: seconds },
              } satisfies typeof KiloAuthorizeRateLimited.Type
              return Effect.succeed(
                HttpServerResponse.jsonUnsafe(body, {
                  status: 429,
                  headers: { "retry-after": String(seconds) },
                }),
              )
            }
            return Effect.fail(
              new ProviderAuthApiError({
                name: "BadRequest",
                data: { reason: error.error === "pending" ? "unavailable" : error.error },
              }),
            )
          }),
        )
      }
      // kilocode_change end
      const payload = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ProviderAuth.AuthorizeInput))(body).pipe(
        Effect.mapError(() => new ProviderAuthApiError({ name: "BadRequest", data: {} })),
      )
      // Match legacy route behavior: when authorize() resolves without a
      // result (e.g. no further redirect), serialize as JSON `null` instead
      // of an empty body so clients can `.json()` parse the response.
      const result = yield* authorize({ params: ctx.params, payload })
      return HttpServerResponse.jsonUnsafe(result ?? null)
    })

    const callback = Effect.fn("ProviderHttpApi.callback")(function* (ctx: {
      params: { providerID: ProviderV2.ID }
      payload: typeof OAuthCallbackInput.Type // kilocode_change
    }) {
      // kilocode_change start
      if (isKiloAuthKey(ctx.params.providerID)) {
        // Matching the cancel/confirm guards: a remote peer may never complete an enrollment here.
        if (!isLocalAccountPeer(yield* HttpServerRequest.HttpServerRequest)) {
          return yield* new ProviderAuthApiError({ name: "BadRequest", data: { reason: "not_available_in_this_mode" } })
        }
        if (ctx.payload.method !== 0 || ctx.payload.code !== undefined || !ctx.payload.attemptID) {
          return yield* new ProviderAuthApiError({ name: "BadRequest", data: { reason: "invalid_request" } })
        }
        const { attemptID } = ctx.payload
        const completed = yield* managedAccountOperation((account) => account.complete(attemptID)).pipe(
          Effect.mapError((error) => {
            trackClientFlowFailure("sign_in", failureReasonForError(error.error), 400)
            return new ProviderAuthApiError({
              name: "ProviderAuthOauthCallbackFailed",
              data: {
                reason: error.error === "pending" ? "unavailable" : error.error,
                ...(error.error === "denied" && error.message ? { message: error.message } : {}),
              },
            })
          }),
        )
        // A reconnect reports the verified account (and whether the user must confirm it); other flows stay `true`.
        return completed ?? true
      }
      // kilocode_change end
      yield* mapProviderAuthError(
        svc.callback({
          providerID: ctx.params.providerID,
          method: ctx.payload.method,
          code: ctx.payload.code,
        }),
      )
      // kilocode_change start - drop old-user presence before instance disposal on Kilo OAuth callback
      if (ctx.params.providerID === "kilo") yield* invalidatePresence()
      // kilocode_change end
      yield* disposeAllInstancesAfterProviderAuthCallback() // kilocode_change
      return true
    })

    // kilocode_change start
    const cancelKiloOAuth = Effect.fn("ProviderHttpApi.cancelKiloOAuth")(function* (ctx: {
      query: { attemptID?: string }
    }) {
      if (!isLocalAccountPeer(yield* HttpServerRequest.HttpServerRequest)) return yield* new HttpApiError.Forbidden({})
      const { attemptID } = ctx.query
      if (!attemptID) return yield* new ManagedAccountApiError({ error: "invalid_request" })
      yield* managedAccountOperation((account) => account.cancelEnrollment(attemptID))
      return true
    })
    // kilocode_change end

    // kilocode_change start
    const confirmKiloOAuth = Effect.fn("ProviderHttpApi.confirmKiloOAuth")(function* (ctx: {
      payload: { attemptID: string }
    }) {
      if (!isLocalAccountPeer(yield* HttpServerRequest.HttpServerRequest)) return yield* new HttpApiError.Forbidden({})
      const projection = yield* managedAccountOperation((account) => account.confirm(ctx.payload.attemptID))
      return projection
    })
    // kilocode_change end

    return handlers
      .handle("list", list)
      .handle("auth", auth)
      .handleRaw("authorize", authorizeRaw)
      .handle("callback", callback)
      .handle("cancelKiloOAuth", cancelKiloOAuth) // kilocode_change
      .handle("confirmKiloOAuth", confirmKiloOAuth) // kilocode_change
  }),
)

// kilocode_change - new file
import { fetchKiloModels, type KiloModelsResult } from "@kilocode/kilo-gateway"
import { Context, Deferred, Duration, Effect, Exit, Fiber, Layer, Option, Schema, Scope, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { Config } from "../config/config"
import { Auth } from "../auth"
import { compatible, organization, token } from "@/kilocode/provider/catalog"
import { delay, retryable } from "@/kilocode/provider/catalog-recovery"
import * as ModelsRefresh from "@opencode-ai/core/kilocode/models-refresh"
import type { Provider } from "@opencode-ai/core/models-dev"
import * as Log from "@opencode-ai/core/util/log"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder" // kilocode_change
import { httpClient } from "@opencode-ai/core/effect/app-node-platform" // kilocode_change
import {
  BASE_URL as FLUENCE_BASE_URL,
  ENV_KEY as FLUENCE_ENV_KEY,
  ENV_URL as FLUENCE_ENV_URL,
  FluenceResponse,
  MAX_RESPONSE_BYTES as FLUENCE_MAX_RESPONSE_BYTES,
  parseModels as parseFluenceModels,
  PROVIDER_ID as FLUENCE_ID,
} from "@/kilocode/fluence/catalog"

type Models = Provider["models"]
type KiloOptions = NonNullable<Parameters<typeof fetchKiloModels>[0]>
type Options = { -readonly [K in keyof KiloOptions]?: KiloOptions[K] } & { apiKey?: string; policyStamp?: string }
type Failure = NonNullable<KiloModelsResult["error"]>
type Result = { readonly models: Models; readonly error?: Failure }
type View = { models?: Models; timestamp?: number; empty?: boolean }
type Flight = { readonly done: Deferred.Deferred<Result, unknown>; version: number }

export interface KiloModels {
  readonly fetch: (options: KiloOptions) => Effect.Effect<KiloModelsResult, unknown>
}

export class KiloModelsService extends Context.Service<KiloModelsService, KiloModels>()(
  "@kilocode/ModelCache/KiloModels",
) {}

export const kiloModelsLayer = Layer.succeed(
  KiloModelsService,
  KiloModelsService.of({ fetch: (options) => Effect.tryPromise(() => fetchKiloModels(options)) }),
)
type Cell = {
  readonly providerID: string
  readonly options: Options
  readonly view: View
  cached?: { readonly result: Result; readonly expires: number }
  flight?: Flight
  recovery?: Fiber.Fiber<void>
}

export interface Interface {
  readonly getFailure: (providerID: string) => Effect.Effect<Failure | undefined>
  readonly failedProviders: () => Effect.Effect<string[]>
  readonly get: (providerID: string) => Effect.Effect<Models | undefined>
  readonly fetch: (providerID: string, options?: Options) => Effect.Effect<Models, unknown>
  readonly refresh: (providerID: string, options?: Options) => Effect.Effect<Models, unknown>
  readonly clear: (providerID: string) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@kilocode/ModelCache") {}

const log = Log.create({ service: "model-cache" })
const ttl = Duration.minutes(5)
const APERTIS_BASE_URL = "https://api.apertis.ai/v1"
const ApertisItem = Schema.Struct({ id: Schema.String, owned_by: Schema.optional(Schema.String) })
const ApertisResponse = Schema.Struct({ data: Schema.optional(Schema.Array(ApertisItem)) })
type ApertisItem = Schema.Schema.Type<typeof ApertisItem>

export const layer: Layer.Layer<
  Service,
  never,
  Auth.Service | Config.Service | KiloModelsService | HttpClient.HttpClient
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const cfg = yield* Config.Service
    const kilo = yield* KiloModelsService
    const http = yield* HttpClient.HttpClient
    const scope = yield* Scope.Scope
    const cells = new Map<string, Cell>()
    const active = new Map<string, Cell>()
    const selected = new Map<string, Cell>()
    const versions = new Map<string, number>()
    const failures = new Map<string, Failure>()

    const getFailure = Effect.fn("ModelCache.getFailure")(function* (providerID: string) {
      return failures.get(providerID)
    })

    const failedProviders = Effect.fn("ModelCache.failedProviders")(function* () {
      return [...failures.keys()]
    })

    const aperture = (item: ApertisItem): Models[string] => ({
      id: item.id,
      name: item.id,
      family: item.owned_by ?? "",
      release_date: "",
      attachment: true,
      reasoning: false,
      temperature: true,
      tool_call: true,
      cost: { input: 0, output: 0 },
      limit: { context: 128000, output: 4096 },
      modalities: { input: ["text", "image"], output: ["text"] },
    })

    const fetchApertisModels = Effect.fn("ModelCache.fetchApertisModels")(function* (options: Options) {
      const baseURL = options.baseURL ?? APERTIS_BASE_URL
      if (!options.apiKey) {
        log.debug("no API key for apertis, skipping model fetch")
        return {}
      }

      const url = `${baseURL.replace(/\/+$/, "")}/models`
      const response = yield* HttpClientRequest.get(url).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.bearerToken(options.apiKey),
        http.execute,
        Effect.timeout("10 seconds"),
      )
      if (response.status < 200 || response.status >= 300) {
        log.error("apertis model fetch failed", { status: response.status })
        return {}
      }

      const json = yield* HttpClientResponse.schemaBodyJson(ApertisResponse)(response)
      return Object.fromEntries((json.data ?? []).map((item) => [item.id, aperture(item)]))
    })

    const cancelResponseBody = (response: HttpClientResponse.HttpClientResponse) =>
      Effect.scoped(Stream.toPull(response.stream)).pipe(Effect.catchCause(() => Effect.void))

    const readBoundedFluenceModels = (response: HttpClientResponse.HttpClientResponse): Effect.Effect<Result> =>
      Effect.gen(function* () {
        const declared = Number(response.headers["content-length"] ?? 0)
        if (Number.isFinite(declared) && declared > FLUENCE_MAX_RESPONSE_BYTES) {
          yield* cancelResponseBody(response)
          return { models: {}, error: { kind: "schema" as const } }
        }
        const chunks: Uint8Array[] = []
        let total = 0
        yield* response.stream.pipe(
          Stream.mapError((err) => {
            const isEmpty =
              typeof err === "object" &&
              err !== null &&
              "reason" in err &&
              typeof err.reason === "object" &&
              err.reason !== null &&
              "_tag" in err.reason &&
              err.reason._tag === "EmptyBodyError"
            return isEmpty ? { kind: "schema" as const } : { kind: "network" as const }
          }),
          Stream.runForEach((chunk) => {
            total += chunk.byteLength
            if (total > FLUENCE_MAX_RESPONSE_BYTES) {
              return Effect.fail({ kind: "schema" as const })
            }
            chunks.push(chunk)
            return Effect.void
          }),
        )
        const merged = new Uint8Array(total)
        let offset = 0
        for (const chunk of chunks) {
          merged.set(chunk, offset)
          offset += chunk.byteLength
        }
        const text = new TextDecoder().decode(merged)
        const raw = yield* Effect.try({
          try: () => JSON.parse(text) as unknown,
          catch: () => ({ kind: "schema" as const }),
        })
        const decoded = Schema.decodeUnknownOption(FluenceResponse)(raw)
        if (Option.isNone(decoded)) {
          return { models: {}, error: { kind: "schema" as const } }
        }
        return { models: parseFluenceModels(decoded.value) }
      }).pipe(
        Effect.catch(
          (err): Effect.Effect<Result> =>
            Effect.succeed({
              models: {},
              error: err.kind === "schema" ? { kind: "schema" as const } : { kind: "network" as const },
            }),
        ),
      )

    const fetchFluenceModels = Effect.fn("ModelCache.fetchFluenceModels")(function* (
      options: Options,
    ): Effect.fn.Return<Result> {
      const trustedURL = (process.env[FLUENCE_ENV_URL]?.trim() || FLUENCE_BASE_URL).replace(/\/+$/, "")
      const baseURL = (options.baseURL?.trim() || trustedURL).replace(/\/+$/, "")
      const url = `${baseURL}/models`
      const base = HttpClientRequest.get(url).pipe(HttpClientRequest.acceptJson)
      // Never forward credentials when baseURL was overridden away from the trusted discovery host.
      const sendKey = baseURL === trustedURL ? options.apiKey : undefined
      const req = sendKey ? HttpClientRequest.bearerToken(base, sendKey) : base
      return yield* Effect.gen(function* () {
        const response = yield* http.execute(req)
        if (response.status < 200 || response.status >= 300) {
          yield* cancelResponseBody(response)
          const kind =
            response.status === 401 || response.status === 403 ? ("unauthorized" as const) : ("http" as const)
          log.error("fluence model fetch failed", { status: response.status })
          return { models: {}, error: { kind, status: response.status } }
        }
        return yield* readBoundedFluenceModels(response)
      }).pipe(
        Effect.timeoutOption("10 seconds"),
        Effect.map(
          (opt): Result => (Option.isSome(opt) ? opt.value : { models: {}, error: { kind: "network" as const } }),
        ),
        Effect.catch((): Effect.Effect<Result> => Effect.succeed({ models: {}, error: { kind: "network" as const } })),
      )
    })

    const authOptions = Effect.fn("ModelCache.authOptions")(function* (providerID: string) {
      if (providerID !== "kilo" && providerID !== "apertis" && providerID !== FLUENCE_ID) return {}
      const config = yield* cfg.get()
      const options: Options = {}

      if (providerID === "kilo") {
        const item = config.provider?.[providerID]
        const info = yield* auth.get(providerID)
        options.kilocodeOrganizationId = organization(item?.options, info)
        options.kilocodeToken = token(item?.options, info)
        log.debug("auth options resolved", {
          providerID,
          hasToken: !!options.kilocodeToken,
          hasOrganizationId: !!options.kilocodeOrganizationId,
        })
      }

      if (providerID === "apertis") {
        const item = config.provider?.[providerID]
        if (item?.options?.apiKey) options.apiKey = item.options.apiKey
        if (item?.options?.baseURL) options.baseURL = item.options.baseURL

        const info = yield* auth.get(providerID)
        if (info?.type === "api") options.apiKey = info.key
        if (process.env.APERTIS_API_KEY) options.apiKey = process.env.APERTIS_API_KEY
        if (process.env.APERTIS_BASE_URL) options.baseURL = process.env.APERTIS_BASE_URL
        log.debug("apertis auth options resolved", {
          providerID,
          hasKey: !!options.apiKey,
          hasBaseURL: !!options.baseURL,
        })
      }

      if (providerID === FLUENCE_ID) {
        // Automatic discovery ignores project-config baseURL so untrusted checked-in configs
        // cannot route stored or environment credentials to an arbitrary host.
        // Key precedence matches runtime provider resolution: config apiKey -> stored auth -> env.
        const item = config.provider?.[providerID]
        const configKey = typeof item?.options?.apiKey === "string" ? item.options.apiKey.trim() : ""
        const info = yield* auth.get(providerID)
        const storedKey = info?.type === "api" ? info.key.trim() : ""
        const envKey = process.env[FLUENCE_ENV_KEY]?.trim() || ""
        const resolvedKey = configKey || storedKey || envKey
        if (resolvedKey) options.apiKey = resolvedKey
        const envUrl = process.env[FLUENCE_ENV_URL]?.trim()
        if (envUrl) options.baseURL = envUrl
        log.debug("fluence auth options resolved", {
          providerID,
          hasKey: !!options.apiKey,
          hasBaseURL: !!options.baseURL,
        })
      }

      return options
    })

    const fetchModels = (providerID: string, options: Options): Effect.Effect<Result, unknown> => {
      if (providerID === "kilo") return kilo.fetch(options)
      if (providerID === "apertis") return fetchApertisModels(options).pipe(Effect.map((models) => ({ models })))
      if (providerID === FLUENCE_ID) return fetchFluenceModels(options)
      log.debug("provider not implemented", { providerID })
      return Effect.succeed({ models: {} })
    }

    const load = Effect.fn("ModelCache.load")(function* (providerID: string, options: Options) {
      if (providerID === "kilo" && !options.memberOnly && !compatible(options))
        return { models: {}, error: { kind: "schema" as const } }
      return yield* fetchModels(providerID, options)
    })

    const resolve = Effect.fn("ModelCache.resolve")(function* (providerID: string, options: Options) {
      if (options.memberOnly) return options
      const resolved = yield* authOptions(providerID).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            log.warn("auth options failed", { providerID, cause })
            return {}
          }),
        ),
      )
      return { ...resolved, ...options }
    })

    const key = (providerID: string, options?: Options) => {
      if (providerID === "kilo") {
        return JSON.stringify([
          providerID,
          options?.baseURL,
          options?.kilocodeOrganizationId,
          options?.kilocodeToken,
          options?.policyStamp,
        ])
      }
      if (providerID === "apertis" || providerID === FLUENCE_ID)
        return JSON.stringify([providerID, options?.baseURL, options?.apiKey])
      return providerID
    }

    const cell = Effect.fn("ModelCache.cell")(function* (providerID: string, options: Options = {}) {
      const input = yield* resolve(providerID, options)
      const id = key(providerID, input)
      const existing = cells.get(id)
      if (existing) return existing
      const view: View = {}
      const next: Cell = { providerID, options: input, view }
      cells.set(id, next)
      return next
    })

    const invalidate = (entry: Cell) =>
      Effect.sync(() => {
        entry.cached = undefined
      })

    const detach = (entry: Cell) =>
      invalidate(entry).pipe(
        Effect.tap(() => (entry.recovery ? Fiber.interrupt(entry.recovery) : Effect.void)),
        Effect.tap(() =>
          Effect.sync(() => {
            entry.flight = undefined
          }),
        ),
      )

    const commit = (providerID: string, version: number, entry: Cell, result: Result) =>
      Effect.gen(function* () {
        if ((versions.get(providerID) ?? 0) !== version) return result.models
        const empty = Object.keys(result.models).length === 0
        const recovered =
          (providerID === "kilo" || providerID === FLUENCE_ID) && entry.view.empty && !empty && !result.error
        if (result.error) {
          failures.set(providerID, result.error)
          log.warn("model fetch error", { providerID, error: result.error })
        } else {
          failures.delete(providerID)
        }
        entry.view.models = result.models
        entry.view.timestamp = Date.now()
        entry.view.empty = empty
        active.set(providerID, entry)
        log.info("models fetched and cached", { providerID, count: Object.keys(result.models).length })
        if (recovered) yield* ModelsRefresh.notify()
        return result.models
      })

    // A refresh belongs to the cache service, not the caller that happened to start it.
    const evaluate = (entry: Cell, version: number): Effect.Effect<Result, unknown> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const cached = entry.cached
          if (cached && cached.expires > Date.now()) {
            yield* commit(entry.providerID, version, entry, cached.result)
            yield* recover(entry, cached.result)
            return cached.result
          }

          const existing = entry.flight
          if (existing) {
            existing.version = version
            return yield* restore(Deferred.await(existing.done))
          }

          const done = yield* Deferred.make<Result, unknown>()
          const flight = { done, version } satisfies Flight
          entry.flight = flight
          yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const exit = yield* restore(load(entry.providerID, entry.options)).pipe(Effect.exit)
              if (entry.flight === flight) {
                entry.flight = undefined
                if (Exit.isSuccess(exit)) {
                  entry.cached = { result: exit.value, expires: Date.now() + Duration.toMillis(ttl) }
                  yield* commit(entry.providerID, flight.version, entry, exit.value)
                }
              }
              yield* Deferred.done(done, exit)
              if (Exit.isSuccess(exit)) yield* recover(entry, exit.value)
            }),
          ).pipe(Effect.forkIn(scope, { startImmediately: true }))
          return yield* restore(Deferred.await(done))
        }),
      )

    const get = Effect.fn("ModelCache.get")(function* (providerID: string) {
      const entry = active.get(providerID)
      if (!entry?.view.models || entry.view.timestamp === undefined) {
        log.debug("cache miss", { providerID })
        return
      }

      const age = Date.now() - entry.view.timestamp
      if (age > Duration.toMillis(ttl)) {
        log.debug("cache expired", { providerID, age })
        entry.view.models = undefined
        entry.view.timestamp = undefined
        yield* invalidate(entry)
        return
      }

      log.debug("cache hit", { providerID, age })
      return entry.view.models
    })

    const fetch = Effect.fn("ModelCache.fetch")(function* (providerID: string, options?: Options) {
      const entry = yield* cell(providerID, options)
      selected.set(providerID, entry)
      const fresh = !entry.options.memberOnly || (entry.cached?.expires ?? 0) > Date.now()
      const cached = fresh && active.get(providerID) === entry ? yield* get(providerID) : undefined
      if (cached) {
        if (entry.cached) yield* recover(entry, entry.cached.result)
        return cached
      }
      const version = (versions.get(providerID) ?? 0) + 1
      versions.set(providerID, version)
      log.info("fetching models", { providerID })
      const result = yield* evaluate(entry, version)
      return result.models
    })

    const refresh = Effect.fn("ModelCache.refresh")(function* (providerID: string, options?: Options) {
      const version = (versions.get(providerID) ?? 0) + 1
      versions.set(providerID, version)
      const entry = yield* cell(providerID, options)
      selected.set(providerID, entry)
      log.info("refreshing models", { providerID })
      yield* invalidate(entry)
      const result = yield* evaluate(entry, version)
      return result.models
    })

    const recover = Effect.fn("ModelCache.recover")(function* (entry: Cell, result: Result) {
      if (
        (entry.providerID !== "kilo" && entry.providerID !== FLUENCE_ID) ||
        selected.get(entry.providerID) !== entry ||
        active.get(entry.providerID) !== entry ||
        entry.recovery ||
        !retryable(result)
      )
        return
      entry.recovery = yield* Effect.gen(function* () {
        let next = result
        for (let attempt = 0; ; attempt++) {
          yield* Effect.sleep(Duration.seconds(delay(next, attempt)))
          // A newer account or endpoint must not be replaced by this retry.
          if (selected.get(entry.providerID) !== entry || active.get(entry.providerID) !== entry) return
          if (entry.cached && !retryable(entry.cached.result)) return
          yield* invalidate(entry)
          const version = (versions.get(entry.providerID) ?? 0) + 1
          versions.set(entry.providerID, version)
          // Catalog fetches report network and HTTP problems as results, so a failure
          // here is unexpected: log it and stop instead of retrying it as a network error.
          const value = yield* evaluate(entry, version).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                log.error("catalog recovery failed", { providerID: entry.providerID, error })
                return undefined
              }),
            ),
          )
          if (!value) return
          next = value
          if (selected.get(entry.providerID) !== entry || active.get(entry.providerID) !== entry) return
          if (retryable(next)) continue
          return
        }
      }).pipe(Effect.ensuring(Effect.sync(() => (entry.recovery = undefined))), Effect.forkIn(scope))
    })

    const clear = Effect.fn("ModelCache.clear")(function* (providerID: string) {
      versions.set(providerID, (versions.get(providerID) ?? 0) + 1)
      const entries = [...cells.entries()].filter(([, entry]) => entry.providerID === providerID)
      yield* Effect.all(
        entries.map(([id, entry]) => detach(entry).pipe(Effect.tap(() => Effect.sync(() => cells.delete(id))))),
        { discard: true },
      )
      active.delete(providerID)
      selected.delete(providerID)
      failures.delete(providerID)
      if (entries.some(([, entry]) => entry.view.models)) {
        log.info("cache cleared", { providerID })
        return
      }
      log.debug("no cache to clear", { providerID })
    })

    return Service.of({ getFailure, failedProviders, get, fetch, refresh, clear })
  }),
)

export const defaultLayer: Layer.Layer<Service> = Layer.suspend(() => AppNodeBuilder.build(node)) // kilocode_change - build from the LayerNode graph

const kiloModels = LayerNode.make({ name: "kilo-models", layer: kiloModelsLayer, deps: [] })
export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [Auth.node, Config.node, kiloModels, httpClient],
})

export * as ModelCache from "./model-cache"

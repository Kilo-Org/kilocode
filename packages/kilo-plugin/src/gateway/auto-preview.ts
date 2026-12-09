export * as GatewayAutoPreview from "./auto-preview.js"

import { createHash } from "node:crypto"
import { KiloAutoPreview, KiloHeaders, type KiloCustomRouter } from "@kilocode/gateway-core"
import type { RpcCallContext, RpcHandlers } from "@opencode/plugin/effect/rpc"
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import type { Model } from "@opencode/schema/model"
import { Cause, Deferred, Effect, Exit } from "effect"

type Methods = RpcHandlers<typeof KiloGatewayRpc.Definition>
type PreviewContext = RpcCallContext<(typeof KiloGatewayRpc.Definition.methods)["autoModel.preview"]>

export const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
export const DEFAULT_CACHE_MAX_ENTRIES = 100

export interface LiveTarget {
  readonly scope: string
  readonly url: string
  readonly headers: Record<string, string>
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>
}

export interface ManagedTargetInput {
  readonly baseURL: string
  readonly headers: Record<string, string>
  readonly gatewayFetch?: (accountVersion: string, url: string, init: RequestInit) => Promise<Response>
  readonly readStatusWithOrg: Effect.Effect<{
    readonly status: { readonly state: string; readonly version?: string | null }
    readonly organizationID: string | null
  }>
  readonly usablePersonal: (version: string, organizationID: string | null) => Effect.Effect<boolean>
  readonly readFailure: (error: unknown) => "failed" | "unauthorized" | "not_available_in_this_mode"
}

export interface PreviewComputeInput {
  readonly prompt: string
  readonly profile: KiloAutoPreview.Profile
  readonly target: LiveTarget | undefined
}

export interface HandlerInput {
  readonly models: Effect.Effect<readonly Model.Info[]>
  /** Resolves the authenticated Gateway preview target; returning `undefined` refuses as `unauthorized`. */
  readonly target?: () => Effect.Effect<LiveTarget | undefined, KiloAutoPreview.PreviewError>
  /** Identifies the active Gateway scope when `compute` is overridden in tests. */
  readonly scope?: () => string
  /** Computes a preview on cache miss. Defaults to the live `POST /api/v1/auto-routing/preview` request. */
  readonly compute?: (input: PreviewComputeInput) => Effect.Effect<KiloAutoPreview.PreviewResult, Error>
  readonly maxEntries?: number
  readonly ttlMs?: number
  readonly now?: () => number
}

interface CacheEntry {
  readonly value: KiloAutoPreview.PreviewResult
  readonly expiresAt: number
}

function cacheKey(scope: string, prompt: string, profile: KiloAutoPreview.Profile): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        scope,
        prompt: KiloAutoPreview.normalizePrompt(prompt),
        profile,
      }),
    )
    .digest("hex")
}

function createCache(opts: { readonly maxEntries: number; readonly ttlMs: number; readonly now: () => number }) {
  const entries = new Map<string, CacheEntry>()
  const inflight = new Map<string, Deferred.Deferred<KiloAutoPreview.PreviewResult, Error>>()
  let activeScope = ""

  const syncScope = (raw: string) => {
    const scope = raw ? createHash("sha256").update(raw).digest("hex") : ""
    if (scope !== activeScope) {
      entries.clear()
      activeScope = scope
    }
    return scope
  }

  const get = (key: string) => {
    const hit = entries.get(key)
    if (!hit) return undefined
    if (opts.now() >= hit.expiresAt) {
      entries.delete(key)
      return undefined
    }
    // Refresh insertion order for LRU eviction.
    entries.delete(key)
    entries.set(key, hit)
    return hit.value
  }

  const set = (key: string, scope: string, value: KiloAutoPreview.PreviewResult) => {
    if (scope !== activeScope || opts.maxEntries <= 0 || opts.ttlMs <= 0) return
    entries.delete(key)
    entries.set(key, { value, expiresAt: opts.now() + opts.ttlMs })
    while (entries.size > opts.maxEntries) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  return { inflight, syncScope, get, set }
}

function resolveModelName(models: readonly Model.Info[], modelID: string): string | undefined {
  return (
    models.find((item) => item.providerID === "kilo" && item.id === modelID)?.name ??
    models.find((item) => item.id === modelID)?.name
  )
}

function toRpcError(context: PreviewContext, err: Error) {
  if (err instanceof KiloAutoPreview.PreviewError) {
    if (err.kind === "unauthorized") return context.error("unauthorized", err.message)
    if (err.kind === "not_available_in_this_mode") return context.error("not_available_in_this_mode", err.message)
  }
  return context.error("failed", err.message)
}

export function legacyTarget(
  readAccount: () => (KiloCustomRouter.Account & { readonly baseURL?: string }) | undefined,
): Effect.Effect<LiveTarget | undefined, KiloAutoPreview.PreviewError> {
  return Effect.sync(() => {
    const account = readAccount()
    if (!account?.token) return undefined
    const url = KiloAutoPreview.previewUrl(account.baseURL ?? account.server)
    return {
      scope: `legacy:${url}:${account.organizationID ?? ""}:${account.token}`,
      url,
      headers: {
        ...KiloHeaders.provider({
          version: account.version ?? "unknown",
          organizationID: account.organizationID,
        }),
        authorization: `Bearer ${account.token}`,
      },
    }
  })
}

export function managedTarget(
  input: ManagedTargetInput,
): Effect.Effect<LiveTarget | undefined, KiloAutoPreview.PreviewError> {
  return Effect.gen(function* () {
    const run = input.gatewayFetch
    if (!run) {
      return yield* Effect.fail(
        new KiloAutoPreview.PreviewError(
          "not_available_in_this_mode",
          "Auto Model preview is not available in this account mode.",
        ),
      )
    }
    const { status, organizationID } = yield* input.readStatusWithOrg
    if (status.state !== "signed_in" || !status.version) return undefined
    if (!(yield* input.usablePersonal(status.version, organizationID))) return undefined
    const version = status.version
    return {
      scope: `managed:${input.baseURL}:${version}:${organizationID ?? ""}`,
      url: `${input.baseURL}${KiloAutoPreview.PREVIEW_PATH}`,
      headers: input.headers,
      fetch: async (url, init) => {
        try {
          return await run(version, url, init)
        } catch (error) {
          const kind = input.readFailure(error)
          if (kind === "unauthorized") {
            throw new KiloAutoPreview.PreviewError("unauthorized", "Sign in again to preview Auto Model selection.")
          }
          if (kind === "not_available_in_this_mode") {
            throw new KiloAutoPreview.PreviewError(
              "not_available_in_this_mode",
              "Auto Model preview is not available in this account mode.",
            )
          }
          throw new KiloAutoPreview.PreviewError("unavailable", "Auto Model preview is temporarily unavailable.")
        }
      },
    }
  })
}

export function handlers(input: HandlerInput): Pick<Methods, "autoModel.preview"> {
  const defaultCompute = (payload: PreviewComputeInput) =>
    Effect.gen(function* () {
      const target = payload.target
      if (!target) {
        return yield* Effect.fail(
          new KiloAutoPreview.PreviewError("unauthorized", "Sign in to Kilo Gateway to preview Auto Model selection."),
        )
      }
      const models = yield* input.models
      return yield* KiloAutoPreview.request({
        url: target.url,
        headers: target.headers,
        prompt: payload.prompt,
        profile: payload.profile,
        fetch: target.fetch,
        resolveModelName: (modelID) => resolveModelName(models, modelID),
      })
    })

  const compute = input.compute ?? defaultCompute
  const cache = createCache({
    maxEntries: input.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES,
    ttlMs: input.ttlMs ?? DEFAULT_CACHE_TTL_MS,
    now: input.now ?? Date.now,
  })

  const run = (key: string, scope: string, payload: PreviewComputeInput) =>
    Effect.gen(function* () {
      const cached = cache.get(key)
      if (cached) return cached

      const pending = cache.inflight.get(key)
      if (pending) {
        const exit = yield* Effect.exit(Deferred.await(pending))
        if (Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)) return yield* exit
      }

      const deferred = Deferred.makeUnsafe<KiloAutoPreview.PreviewResult, Error>()
      const release = () => {
        if (cache.inflight.get(key) === deferred) cache.inflight.delete(key)
      }
      return yield* Effect.uninterruptibleMask((restore) => {
        cache.inflight.set(key, deferred)
        return restore(compute(payload)).pipe(
          Effect.onExit((exit) => {
            release()
            if (Exit.isSuccess(exit)) cache.set(key, scope, exit.value)
            return Deferred.done(deferred, exit)
          }),
        )
      })
    })

  return {
    "autoModel.preview": (args, context) =>
      Effect.gen(function* () {
        const prompt = KiloAutoPreview.normalizePrompt(args.prompt)
        if (!prompt)
          return yield* Effect.fail(context.error("failed", "Prompt is required to preview Auto Model selection"))
        const resolved = input.target
          ? yield* input.target().pipe(Effect.mapError((err) => toRpcError(context, err)))
          : undefined
        if (!input.compute && !resolved) {
          return yield* Effect.fail(
            context.error("unauthorized", "Sign in to Kilo Gateway to preview Auto Model selection."),
          )
        }
        const profile = KiloAutoPreview.resolveProfile({
          ...(args.profile ? { profile: args.profile } : {}),
          ...(args.currentModel ? { currentModel: args.currentModel } : {}),
        })
        const scope = cache.syncScope(resolved?.scope ?? input.scope?.() ?? "")
        return yield* run(cacheKey(scope, prompt, profile), scope, { prompt, profile, target: resolved }).pipe(
          Effect.mapError((err) => toRpcError(context, err)),
        )
      }),
  }
}

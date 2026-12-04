import type { Context } from "@opencode/plugin/effect/plugin"
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Cause, Effect, Option, Schema } from "effect"
import { MAX_CONCURRENT_BATCHES } from "./graph-format"

export const AUTOREVIEW_STORAGE_KEY = "autoreview/enabled"
export const REVIEW_MODEL_STORAGE_KEY = "review/model"
export const AUTOREVIEW_MODEL_STORAGE_KEY = "autoreview/model"
export const REVIEW_PARALLELISM_STORAGE_KEY = "review/parallelism"
export const MIN_REVIEW_PARALLELISM = KiloReviewRpc.MIN_PARALLELISM
export const MAX_REVIEW_PARALLELISM = KiloReviewRpc.MAX_PARALLELISM
export const DEFAULT_REVIEW_PARALLELISM = MAX_CONCURRENT_BATCHES

const EnabledConfig = Schema.Struct({
  enabled: Schema.Boolean,
}).annotate({ identifier: "KiloReview.EnabledConfig" })

const decodeEnabled = Schema.decodeUnknownOption(EnabledConfig)
const decodeModelRef = Schema.decodeUnknownOption(Schema.NullOr(Model.Ref))
const decodeParallelism = Schema.decodeUnknownOption(Schema.NullOr(KiloReviewRpc.Parallelism))

export function readAutoReviewEnabled(storage: Context["storage"]): Effect.Effect<boolean> {
  return storage.get(AUTOREVIEW_STORAGE_KEY).pipe(
    Effect.map((raw) => {
      const decoded = decodeEnabled(raw)
      return Option.isSome(decoded) ? decoded.value.enabled : false
    }),
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(false))),
  )
}

export function writeAutoReviewEnabled(storage: Context["storage"], enabled: boolean) {
  return storage.set(AUTOREVIEW_STORAGE_KEY, { enabled })
}

export function readStoredModel(storage: Context["storage"], key: string): Effect.Effect<Model.Ref | null> {
  return storage.get(key).pipe(
    Effect.map((raw) => {
      if (raw === undefined || raw === null) return null
      const decoded = decodeModelRef(raw)
      return Option.isSome(decoded) ? decoded.value : null
    }),
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(null))),
  )
}

export function writeStoredModel(storage: Context["storage"], key: string, ref: Model.Ref | null) {
  return storage.set(key, ref)
}

export function readStoredParallelism(storage: Context["storage"]): Effect.Effect<number | null> {
  return storage.get(REVIEW_PARALLELISM_STORAGE_KEY).pipe(
    Effect.map((raw) => {
      if (raw === undefined || raw === null) return null
      const decoded = decodeParallelism(raw)
      return Option.isSome(decoded) ? decoded.value : null
    }),
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(null))),
  )
}

export function writeStoredParallelism(storage: Context["storage"], value: number | null) {
  return storage.set(REVIEW_PARALLELISM_STORAGE_KEY, value)
}

export function readReviewSettings(storage: Context["storage"]): Effect.Effect<KiloReviewRpc.ReviewSettings> {
  return Effect.gen(function* () {
    const autoReviewEnabled = yield* readAutoReviewEnabled(storage)
    const reviewModel = yield* readStoredModel(storage, REVIEW_MODEL_STORAGE_KEY)
    const autoReviewModel = yield* readStoredModel(storage, AUTOREVIEW_MODEL_STORAGE_KEY)
    const reviewParallelism = yield* readStoredParallelism(storage)
    return { autoReviewEnabled, reviewModel, autoReviewModel, reviewParallelism }
  })
}

export function writeReviewSettings(
  storage: Context["storage"],
  patch: KiloReviewRpc.SetSettingsInput,
): Effect.Effect<KiloReviewRpc.ReviewSettings> {
  return Effect.gen(function* () {
    if (patch.autoReviewEnabled !== undefined) {
      yield* writeAutoReviewEnabled(storage, patch.autoReviewEnabled)
    }
    if (patch.reviewModel !== undefined) {
      yield* writeStoredModel(storage, REVIEW_MODEL_STORAGE_KEY, patch.reviewModel)
    }
    if (patch.autoReviewModel !== undefined) {
      yield* writeStoredModel(storage, AUTOREVIEW_MODEL_STORAGE_KEY, patch.autoReviewModel)
    }
    if (patch.reviewParallelism !== undefined) {
      yield* writeStoredParallelism(storage, patch.reviewParallelism)
    }
    return yield* readReviewSettings(storage)
  })
}

export type ParsedModelFlag =
  | { readonly kind: "set"; readonly model: Model.Ref }
  | { readonly kind: "clear" }
  | { readonly kind: "invalid"; readonly raw: string }

/** Parses `<providerID>/<modelID>` or `<providerID>/<modelID>#<variant>`. */
export function parseModelRef(raw: string): Model.Ref | undefined {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return undefined
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash === trimmed.length - 1) return undefined
  const providerID = trimmed.slice(0, slash)
  if (providerID.includes("#")) return undefined
  const rest = trimmed.slice(slash + 1)
  const hash = rest.indexOf("#")
  const id = hash === -1 ? rest : rest.slice(0, hash)
  const variant = hash === -1 ? undefined : rest.slice(hash + 1)
  if (!id || (variant !== undefined && (!variant || variant.includes("#")))) return undefined
  return Model.Ref.make({
    providerID: Provider.ID.make(providerID),
    id: Model.ID.make(id),
    ...(variant ? { variant: Model.VariantID.make(variant) } : {}),
  })
}

/** Parses `<providerID>/<modelID>[#<variant>]` or `default`/`reset`/`none` for `/autoreview --model`. */
export function parseModelFlag(raw: string): ParsedModelFlag {
  const trimmed = raw.trim()
  if (!trimmed) return { kind: "invalid", raw }
  const lower = trimmed.toLowerCase()
  if (lower === "default" || lower === "reset" || lower === "none" || lower === "auto") {
    return { kind: "clear" }
  }
  const model = parseModelRef(trimmed)
  if (!model) return { kind: "invalid", raw: trimmed }
  return { kind: "set", model }
}

export type ParsedParallelismFlag =
  | { readonly kind: "set"; readonly value: number }
  | { readonly kind: "clear" }
  | { readonly kind: "invalid"; readonly raw: string }

/** Parses an integer in `1..64` or `default`/`reset`/`none`/`auto` for review parallelism configuration. */
export function parseParallelismFlag(raw: string): ParsedParallelismFlag {
  const trimmed = raw.trim()
  if (!trimmed) return { kind: "invalid", raw }
  const lower = trimmed.toLowerCase()
  if (lower === "default" || lower === "reset" || lower === "none" || lower === "auto") {
    return { kind: "clear" }
  }
  if (!/^\d+$/.test(trimmed)) return { kind: "invalid", raw: trimmed }
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < MIN_REVIEW_PARALLELISM || value > MAX_REVIEW_PARALLELISM) {
    return { kind: "invalid", raw: trimmed }
  }
  return { kind: "set", value }
}

export function formatModelRef(ref: Model.Ref | null | undefined, fallbackLabel = "default"): string {
  if (!ref) return fallbackLabel
  return ref.variant && ref.variant !== "default" ? `${ref.providerID}/${ref.id}#${ref.variant}` : `${ref.providerID}/${ref.id}`
}

export function formatParallelism(value: number | null | undefined, fallbackLabel = `default (${DEFAULT_REVIEW_PARALLELISM})`): string {
  if (value === null || value === undefined) return fallbackLabel
  return `${value} parallel agent${value === 1 ? "" : "s"}`
}

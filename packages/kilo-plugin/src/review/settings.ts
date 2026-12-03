import type { Context } from "@opencode/plugin/effect/plugin"
import type { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Cause, Effect, Option, Schema } from "effect"

export const AUTOREVIEW_STORAGE_KEY = "autoreview/enabled"
export const REVIEW_MODEL_STORAGE_KEY = "review/model"
export const AUTOREVIEW_MODEL_STORAGE_KEY = "autoreview/model"

const EnabledConfig = Schema.Struct({
  enabled: Schema.Boolean,
}).annotate({ identifier: "KiloReview.EnabledConfig" })

const decodeEnabled = Schema.decodeUnknownOption(EnabledConfig)
const decodeModelRef = Schema.decodeUnknownOption(Schema.NullOr(Model.Ref))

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

export function readReviewSettings(storage: Context["storage"]): Effect.Effect<KiloReviewRpc.ReviewSettings> {
  return Effect.gen(function* () {
    const enabledRaw = yield* storage.get(AUTOREVIEW_STORAGE_KEY).pipe(
      Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(undefined))),
    )
    const decodedEnabled = decodeEnabled(enabledRaw)
    const autoReviewEnabled = Option.isSome(decodedEnabled) ? decodedEnabled.value.enabled : false
    const reviewModel = yield* readStoredModel(storage, REVIEW_MODEL_STORAGE_KEY)
    const autoReviewModel = yield* readStoredModel(storage, AUTOREVIEW_MODEL_STORAGE_KEY)
    return { autoReviewEnabled, reviewModel, autoReviewModel }
  })
}

export function writeReviewSettings(
  storage: Context["storage"],
  patch: KiloReviewRpc.SetSettingsInput,
): Effect.Effect<KiloReviewRpc.ReviewSettings> {
  return Effect.gen(function* () {
    if (patch.autoReviewEnabled !== undefined) {
      yield* storage.set(AUTOREVIEW_STORAGE_KEY, { enabled: patch.autoReviewEnabled })
    }
    if (patch.reviewModel !== undefined) {
      yield* writeStoredModel(storage, REVIEW_MODEL_STORAGE_KEY, patch.reviewModel)
    }
    if (patch.autoReviewModel !== undefined) {
      yield* writeStoredModel(storage, AUTOREVIEW_MODEL_STORAGE_KEY, patch.autoReviewModel)
    }
    return yield* readReviewSettings(storage)
  })
}

export type ParsedModelFlag =
  | { readonly kind: "set"; readonly model: Model.Ref }
  | { readonly kind: "clear" }
  | { readonly kind: "invalid"; readonly raw: string }

/** Parses `<providerID>/<modelID>` or `default`/`reset`/`none` for `/autoreview --model`. */
export function parseModelFlag(raw: string): ParsedModelFlag {
  const trimmed = raw.trim()
  if (!trimmed) return { kind: "invalid", raw }
  const lower = trimmed.toLowerCase()
  if (lower === "default" || lower === "reset" || lower === "none" || lower === "auto") {
    return { kind: "clear" }
  }
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash === trimmed.length - 1) return { kind: "invalid", raw: trimmed }
  const providerID = trimmed.slice(0, slash).trim()
  const id = trimmed.slice(slash + 1).trim()
  if (!providerID || !id) return { kind: "invalid", raw: trimmed }
  return {
    kind: "set",
    model: Model.Ref.make({ providerID: Provider.ID.make(providerID), id: Model.ID.make(id) }),
  }
}

export function formatModelRef(ref: Model.Ref | null | undefined, fallbackLabel = "default"): string {
  if (!ref) return fallbackLabel
  return `${ref.providerID}/${ref.id}`
}

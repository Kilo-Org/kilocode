// Live Code Review and Auto-Review settings backed by `kilocode.review` RPC (`getSettings` / `setSettings`).
// Changes persist immediately in server plugin storage and apply to the next review without restarting.
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { showToast } from "@kilocode/kilo-ui/toast"
import { Component, createEffect, createSignal, on, onCleanup } from "solid-js"
import { useLanguage } from "../../context/language"
import { useV2 } from "../../v2/client"
import ModelPicker, { type ModelPickerValue } from "./ModelPicker"
import SettingsRow from "./SettingsRow"

function toPickerValue(ref: Model.Ref | null | undefined): ModelPickerValue | undefined {
  if (!ref) return undefined
  return { providerID: ref.providerID, modelID: ref.id, ...(ref.variant ? { variant: ref.variant } : {}) }
}

function toModelRef(value: ModelPickerValue | undefined): Model.Ref | null {
  if (!value) return null
  return Model.Ref.make({
    providerID: Provider.ID.make(value.providerID),
    id: Model.ID.make(value.modelID),
    ...(value.variant ? { variant: Model.VariantID.make(value.variant) } : {}),
  })
}

const ReviewModelRows: Component = () => {
  const language = useLanguage()
  const v2 = useV2()
  const rpc = v2.api.rpc(KiloReviewRpc.Definition)
  const [settings, setSettings] = createSignal<KiloReviewRpc.ReviewSettings | undefined>(undefined)
  const [parallelismDraft, setParallelismDraft] = createSignal<string | undefined>(undefined)

  const load = () => {
    void rpc
      .getSettings({}, { location: { directory: v2.directory } })
      .then((res) => setSettings(res))
      .catch(() => undefined)
  }

  createEffect(
    on(v2.connection.status, (status) => {
      if (status === "connected") load()
    }),
  )

  const off = rpc.events.on("settingsUpdated", (event) => {
    setSettings(event.data)
  })
  onCleanup(off)

  const save = (patch: KiloReviewRpc.SetSettingsInput) => {
    void rpc
      .setSettings(patch, { location: { directory: v2.directory } })
      .then((updated) => setSettings(updated))
      .catch((error: unknown) => {
        showToast({
          variant: "error",
          title: language.t("settings.review.saveFailed"),
          description: error instanceof Error ? error.message : String(error),
        })
      })
  }

  const parallelismValue = () => {
    const draft = parallelismDraft()
    if (draft !== undefined) return draft
    const stored = settings()?.reviewParallelism
    return stored !== null && stored !== undefined ? String(stored) : ""
  }

  const commitParallelism = () => {
    const draft = parallelismDraft()
    if (draft === undefined) return
    const trimmed = draft.trim()
    setParallelismDraft(undefined)
    if (!trimmed) {
      if (settings()?.reviewParallelism !== null) save({ reviewParallelism: null })
      return
    }
    const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN
    if (!Number.isInteger(parsed) || parsed < KiloReviewRpc.MIN_PARALLELISM || parsed > KiloReviewRpc.MAX_PARALLELISM) {
      showToast({
        variant: "error",
        title: language.t("settings.review.parallelism.title"),
        description: language.t("settings.review.parallelism.invalid"),
      })
      return
    }
    if (parsed !== settings()?.reviewParallelism) save({ reviewParallelism: parsed })
  }

  return (
    <>
      <SettingsRow
        title={language.t("settings.review.model.title")}
        description={language.t("settings.review.model.description")}
      >
        <ModelPicker
          value={toPickerValue(settings()?.reviewModel)}
          onChange={(next) => save({ reviewModel: toModelRef(next) })}
          clearable
          preserveVariantOnReselect
          clearLabel={language.t("settings.review.model.default")}
          showVariants={false}
        />
      </SettingsRow>
      <SettingsRow
        title={language.t("settings.review.autoModel.title")}
        description={language.t("settings.review.autoModel.description")}
      >
        <ModelPicker
          value={toPickerValue(settings()?.autoReviewModel)}
          onChange={(next) => save({ autoReviewModel: toModelRef(next) })}
          clearable
          preserveVariantOnReselect
          clearLabel={language.t("settings.review.autoModel.default")}
          showVariants={false}
        />
      </SettingsRow>
      <SettingsRow
        title={language.t("settings.review.parallelism.title")}
        description={language.t("settings.review.parallelism.description")}
      >
        <div style={{ width: "160px" }}>
          <TextField
            type="number"
            inputMode="numeric"
            min={String(KiloReviewRpc.MIN_PARALLELISM)}
            max={String(KiloReviewRpc.MAX_PARALLELISM)}
            step="1"
            value={parallelismValue()}
            placeholder={String(KiloReviewRpc.DEFAULT_PARALLELISM)}
            onChange={(value) => setParallelismDraft(value)}
            onBlur={commitParallelism}
            onKeyDown={(event: KeyboardEvent) => {
              if (event.key === "Enter") {
                event.preventDefault()
                commitParallelism()
              }
              if (event.key === "Escape") {
                setParallelismDraft(undefined)
              }
            }}
            hideLabel
            label={language.t("settings.review.parallelism.title")}
          />
        </div>
      </SettingsRow>
    </>
  )
}

export default ReviewModelRows

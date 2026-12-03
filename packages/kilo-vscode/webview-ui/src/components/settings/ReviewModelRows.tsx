// Live Code Review and Auto-Review model selectors backed by `kilocode.review` RPC (`getSettings` / `setSettings`).
// Changes persist immediately in server plugin storage and apply to the next review without restarting.
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { showToast } from "@kilocode/kilo-ui/toast"
import { Component, createEffect, createSignal, on, onCleanup } from "solid-js"
import { useLanguage } from "../../context/language"
import { useV2 } from "../../v2/client"
import ModelPicker, { type ModelPickerValue } from "./ModelPicker"
import SettingsRow from "./SettingsRow"

function toPickerValue(ref: Model.Ref | null | undefined): ModelPickerValue | undefined {
  if (!ref) return undefined
  return { providerID: ref.providerID, modelID: ref.id }
}

function toModelRef(value: ModelPickerValue | undefined): Model.Ref | null {
  if (!value) return null
  return Model.Ref.make({ providerID: Provider.ID.make(value.providerID), id: Model.ID.make(value.modelID) })
}

const ReviewModelRows: Component = () => {
  const language = useLanguage()
  const v2 = useV2()
  const rpc = v2.api.rpc(KiloReviewRpc.Definition)
  const [settings, setSettings] = createSignal<KiloReviewRpc.ReviewSettings | undefined>(undefined)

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
          clearLabel={language.t("settings.review.autoModel.default")}
          showVariants={false}
        />
      </SettingsRow>
    </>
  )
}

export default ReviewModelRows

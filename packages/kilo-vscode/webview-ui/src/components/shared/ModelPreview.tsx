// The expanded model picker preview of v1: the highlighted model's badges, prices, context, Terminal Bench,
// capabilities, description and auto routing choices, from the v2 catalog and the Kilo Gateway metadata.
import { createMemo, Show, For, type Component } from "solid-js"
import { Dynamic } from "solid-js/web"
import { useModelPreferences } from "../../context/model-preferences"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useLanguage } from "../../context/language"
import {
  autoChoices,
  autoSummary,
  freeDataLabel,
  hasByok,
  isAuto,
  isDataCollectedModel,
  KILO_GATEWAY_ID,
  sanitizeName,
  type PickerModel,
} from "./model-selector-utils"
import { avgPrice, fmtAttemptCost, fmtCachedPrice, fmtPrice, fmtTerminalBenchScore } from "./model-preview-utils"

interface Props {
  model: PickerModel | null
  models?: readonly PickerModel[]
  /** Show the favorite star; false for pickers without favorites, as the rows. */
  favorites?: boolean
  /**
   * Renders a description as Markdown. The chat and the Agent Manager pass it; the Settings panel shows the raw
   * description, so its bundle does not carry the Markdown, code and diff stack.
   */
  description?: Component<{ text: string }>
}

function fmtContext(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)}K`
  return String(n)
}

function fmtDate(s: string): string {
  const d = new Date(s)
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short" })
}

const MODALITY_KEYS: Record<string, string> = {
  text: "model.preview.modality.text",
  image: "model.preview.modality.image",
  audio: "model.preview.modality.audio",
  video: "model.preview.modality.video",
  pdf: "model.preview.modality.pdf",
}

export const ModelPreview: Component<Props> = (props) => {
  const m = () => props.model
  const preferences = useModelPreferences()
  const language = useLanguage()

  return (
    <div class="model-preview">
      <Show when={m()}>
        {(model) => {
          const cost = () => model().cost
          const hasPricing = () => cost() && (cost()!.input > 0 || cost()!.output > 0)
          const bench = () => model().terminalBench
          const cachedText = () => {
            if (!cost() || !hasPricing()) return ""
            return fmtCachedPrice(cost()!) ?? language.t("model.preview.value.notSupported")
          }
          const avg = () => (cost() && hasPricing() ? avgPrice(cost()!) : undefined)
          const freeLabel = () => language.t("model.tag.free")
          const dataLabel = () => freeDataLabel(language.t("model.tag.free"), language.t("model.tag.dataCollected"))
          const autoLabel = () => autoSummary(model())
          const choices = createMemo(() => autoChoices(model(), props.models ?? []))
          const choicesLabel = () => language.t("model.preview.group.autoEfficientChoices")
          const ctx = () => model().limit?.context
          const caps = () => model().capabilities
          const inputs = () => caps()?.input
          const activeModalities = () =>
            inputs()
              ? (Object.entries(inputs()!) as [string, boolean][])
                  .filter(([, v]) => v)
                  .map(([k]) => {
                    const key = MODALITY_KEYS[k]
                    return key ? language.t(key) : k
                  })
              : []

          return (
            <>
              {/* Header — name + provider + star */}
              <div class="model-preview-header">
                <div class="model-preview-title-row">
                  <div class="model-preview-name-row">
                    <span class="model-preview-name">{sanitizeName(model().name)}</span>
                    <Show when={props.favorites !== false && preferences}>
                      {(prefs) => {
                        const starred = () =>
                          prefs()
                            .favorites()
                            .some((f) => f.providerID === model().providerID && f.modelID === model().id)
                        return (
                          <button
                            type="button"
                            class={`model-selector-star model-selector-star--preview${starred() ? " model-selector-star--active" : ""}`}
                            aria-label={
                              starred() ? language.t("model.favorite.remove") : language.t("model.favorite.add")
                            }
                            aria-pressed={starred()}
                            onClick={() => prefs().toggleFavorite(model().providerID, model().id)}
                          >
                            <Icon name={starred() ? "star-filled" : "star"} size="small" />
                          </button>
                        )
                      }}
                    </Show>
                  </div>
                  <Show when={isAuto(model()) || model().isFree || hasByok(model()) || isDataCollectedModel(model())}>
                    <span class="model-preview-free-data">
                      <Show when={isAuto(model())}>
                        <Tooltip value={autoLabel()} placement="top">
                          <span class="model-preview-auto-icon" aria-label={autoLabel()}>
                            <Icon name="models" size="small" />
                          </span>
                        </Tooltip>
                      </Show>
                      <Show when={model().isFree && !hasByok(model())}>
                        <span class="model-preview-badge model-preview-badge--free">{freeLabel()}</span>
                      </Show>
                      <Show when={hasByok(model())}>
                        <span class="model-preview-badge">BYOK</span>
                      </Show>
                      <Show when={isDataCollectedModel(model())}>
                        <Tooltip value={dataLabel()} placement="top">
                          <span class="model-preview-free-data-icon" aria-label={dataLabel()}>
                            <Icon name="book-open-check" size="small" />
                          </span>
                        </Tooltip>
                      </Show>
                    </span>
                  </Show>
                </div>
                <span class="model-preview-provider">{model().providerName}</span>
              </div>

              {/* Properties grid */}
              <div class="model-preview-grid">
                {/* Release date */}
                <Show when={model().releaseDate}>
                  <span class="model-preview-label">{language.t("model.preview.label.released")}</span>
                  <span class="model-preview-value">{fmtDate(model().releaseDate!)}</span>
                </Show>

                {/* Pricing — hidden for free models, models without fixed pricing, and BYOK models, which the upstream
                    provider bills at its own price */}
                <Show when={cost() && !model().isFree && !hasByok(model()) && hasPricing()}>
                  <span class="model-preview-label">{language.t("model.preview.label.input")}</span>
                  <span class="model-preview-value">{fmtPrice(cost()!.input)}</span>
                  <span class="model-preview-label">{language.t("model.preview.label.output")}</span>
                  <span class="model-preview-value">{fmtPrice(cost()!.output)}</span>
                  <span class="model-preview-label">{language.t("model.preview.label.cached")}</span>
                  <span class="model-preview-value">{cachedText()}</span>
                  <Tooltip value={language.t("model.preview.tooltip.average")} placement="top">
                    <span class="model-preview-label model-preview-label--hint" tabIndex={0}>
                      {language.t("model.preview.label.average")}
                    </span>
                  </Tooltip>
                  <span class="model-preview-value">{fmtPrice(avg()!)}</span>
                  <Show when={model().providerID === KILO_GATEWAY_ID}>
                    <span class="model-preview-price-note">{language.t("model.preview.priceDisclaimer")}</span>
                  </Show>
                </Show>

                {/* "Usually": a request the connected key or account cannot serve may fall back to Kilo credits. */}
                <Show when={hasByok(model())}>
                  <span class="model-preview-price-note">{language.t("model.preview.byokBilling")}</span>
                </Show>

                <Show when={isDataCollectedModel(model())}>
                  <span class="model-preview-data-line" aria-label={dataLabel()}>
                    <Icon name="book-open-check" size="small" />
                    <span>- {dataLabel()}</span>
                  </span>
                </Show>

                {/* Context window */}
                <Show when={ctx()}>
                  <span class="model-preview-label">{language.t("model.preview.label.context")}</span>
                  <span class="model-preview-value">{fmtContext(ctx()!)}</span>
                </Show>
              </div>

              {/* Terminal Bench — independent from token pricing */}
              <Show when={bench()}>
                <div class="model-preview-group">
                  <span class="model-preview-group-title">{language.t("model.preview.group.terminalBench")}</span>
                  <div class="model-preview-grid">
                    <span class="model-preview-label">{language.t("model.preview.label.completion")}</span>
                    <span class="model-preview-value">{fmtTerminalBenchScore(bench()!.overallScore)}</span>
                    <span class="model-preview-label">{language.t("model.preview.label.costAttempt")}</span>
                    <span class="model-preview-value">{fmtAttemptCost(bench()!.avgAttemptCostUsd)}</span>
                  </div>
                </div>
              </Show>

              {/* Capabilities — free badge moved to header */}
              <Show when={caps()?.reasoning || activeModalities().length > 0}>
                <div class="model-preview-caps">
                  <Show when={caps()?.reasoning}>
                    <span class="model-preview-badge model-preview-badge--reasoning">
                      {language.t("model.preview.badge.reasoning")}
                    </span>
                  </Show>
                  <For each={activeModalities()}>{(label) => <span class="model-preview-badge">{label}</span>}</For>
                </div>
              </Show>

              {/* Description */}
              <Show when={model().options?.description}>
                <div class="model-preview-description">
                  <Show when={props.description} fallback={model().options!.description!}>
                    {(description) => <Dynamic component={description()} text={model().options!.description!} />}
                  </Show>
                </div>
              </Show>

              <Show when={choices().length > 0}>
                <div class="model-preview-group">
                  <span class="model-preview-group-title">{choicesLabel()}</span>
                  <div class="model-preview-candidates" aria-label={choicesLabel()}>
                    <For each={choices()}>
                      {(item) => (
                        <span class="model-preview-candidate" title={item.id}>
                          <span class="model-preview-candidate-name">{item.name}</span>
                          <span class="model-preview-candidate-id">{item.id}</span>
                        </span>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
            </>
          )
        }}
      </Show>
    </div>
  )
}

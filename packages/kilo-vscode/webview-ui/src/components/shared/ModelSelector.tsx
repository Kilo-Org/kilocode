/**
 * ModelSelector component
 * Popover-based selector for choosing a provider/model in the chat prompt area.
 *
 * ModelSelectorBase is the v1 picker over the native v2 model catalog: favorites, Auto, Recommended and Most used
 * groups, the v1 search ranking, keyboard model, expanded preview and badges. The Kilo Gateway metadata comes from the
 * `kilocode.gateway` `models` RPC (`gateway` prop); favorites, recents and usage come from the optional model
 * preferences context. The tree state is in model-selector-state.ts, the rows in ModelSelectorRow.tsx and the v2 chat
 * binding in v2/selectors.tsx.
 */

import { createSignal, createMemo, createEffect, createUniqueId, onCleanup, Show, type Component } from "solid-js"
import { $RAW, unwrap } from "solid-js/store"
import type { ModelInfo, ProviderInfo } from "@opencode/client"
import { Virtualizer } from "virtua/solid"
import { PopupSelector } from "./PopupSelector"
import { Button } from "@kilocode/kilo-ui/button"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useLanguage } from "../../context/language"
import { useModelPreferences } from "../../context/model-preferences"
import { useVSCode } from "../../context/vscode"
import type { KiloModelEntry } from "../../v2/kilo-models"
import { useViewActive } from "../../v2/view-active"
import { pickerModels } from "./model-selector-filter"
import { isDataCollectedModel, freeDataLabel, buildTriggerLabel, toPickerModels } from "./model-selector-utils"
import { createModelTree, dragSplitter } from "./model-selector-state"
import { ModelSelectorNode } from "./ModelSelectorRow"
import { ModelPreview } from "./ModelPreview"

export type ModelValue = { providerID: string; modelID: string }

export interface ModelSelectorBaseProps {
  /** The location catalog; undefined while it loads. */
  models: ModelInfo[] | undefined
  providers: ProviderInfo[] | undefined
  /** Kilo Gateway metadata by model id: order, badges, description. Without it Gateway rows show no Gateway data. */
  gateway?: ReadonlyMap<string, KiloModelEntry>
  /** Current selection (null = nothing selected) */
  value: ModelValue | null
  /** Called when the user picks a model */
  onSelect: (providerID: string, modelID: string) => void
  /** Called after a pick closes the popover */
  onPick?: () => void
  /** Called after Escape closes the popover without picking */
  onCancel?: () => void
  /** Popover placement — defaults to "top-start" */
  placement?: "top-start" | "bottom-start" | "bottom-end" | "top-end"
  /** Allow clearing the selection (shows a "Not set" option) */
  allowClear?: boolean
  /** Label shown for the clear option */
  clearLabel?: string
  /** Include the kilo-auto/small model in the list — defaults to false */
  includeAutoSmall?: boolean
  /** Show favorites group and favorite buttons — defaults to true. */
  favorites?: boolean
  descriptionRenderer?: Component<{ text: string }>
  /** Delay outside dismissal while the popover opens inside a dialog. */
  deferDismiss?: boolean
  /** Render inline instead of through a portal when nested in a dialog. */
  portal?: boolean
  /** Accessible purpose of this model setting or selector. */
  label?: string
  /** Additional accessible context for this model setting. */
  description?: string
  /** Only respond to picker events from this prompt scope. */
  trigger?: string
  /** Disable this prompt-scoped selector while a permission owns the prompt. */
  blocked?: boolean
  /** Trigger text when nothing is selected. Defaults to the "Select model" prompt label. */
  placeholder?: string
  /** Why the Kilo Gateway catalog failed to load, shown when no model is usable. */
  failure?: string
  /** Called when activating the trigger while `failure` is shown with no usable model, e.g. Sign-In. */
  onFailureAction?: () => void
  /** Force compact layout (used by inline `@` model references without changing the saved preference). */
  collapsed?: boolean
}

export const ModelSelectorBase: Component<ModelSelectorBaseProps> = (props) => {
  const language = useLanguage()
  const vscode = useVSCode()
  // The preferences are optional, as v1's session context: a picker without them shows no favorites or most used.
  const prefs = useModelPreferences()
  const stars = () => !!prefs && props.favorites !== false
  const uid = createUniqueId()
  const listID = `${uid}-models`
  const previewID = `${uid}-preview`
  const descriptionID = `${uid}-description`
  const optionID = (key: string) => `${uid}-option-${encodeURIComponent(key)}`
  // Location sync replaces the whole catalog. Track that replacement, not every nested cost and capability.
  const models = createMemo(() => {
    const list = props.models ?? []
    return $RAW in list ? unwrap(list) : list
  })
  const usable = createMemo(() => pickerModels(models(), props.includeAutoSmall))
  const activeModel = createMemo(() => {
    // Resolving a draft's default model can itself scan the catalog.
    const value = props.value
    const model = value && models().find((m) => m.providerID === value.providerID && m.id === value.modelID)
    return model ? toPickerModels([model], props.providers, props.gateway)[0] : undefined
  })

  const [open, setOpen] = createSignal(false)
  // The host-persisted expand preference; inline `@` references force the compact layout and never touch it.
  const expanded = () => !props.collapsed && vscode.getModelSelectorExpanded()
  const refs: {
    wrapper?: HTMLDivElement
    splitter?: HTMLDivElement
    body?: HTMLDivElement
    preview?: HTMLDivElement
  } = {}
  const chrome = () => (refs.wrapper?.offsetHeight ?? 0) + (refs.splitter?.offsetHeight ?? 0)

  // Only connected providers and the Kilo Gateway, built only while open; the trigger needs no closed catalog.
  const visibleModels = createMemo(() => (open() ? toPickerModels(usable(), props.providers, props.gateway) : []))
  const hasProviders = createMemo(() => usable().length > 0)
  const canOpen = () => hasProviders() || ((props.allowClear ?? false) && !!props.value)
  // With no usable model, the catalog reason explains more than a selection that cannot resolve.
  const failure = () => (!activeModel() && props.models && !hasProviders() ? props.failure : undefined)
  const openOrAct = (value: boolean) => {
    if (value && props.blocked) return
    if (value && !canOpen() && failure() && props.onFailureAction) return props.onFailureAction()
    setOpen(value)
  }

  const tree = createModelTree({
    open,
    visible: visibleModels,
    active: activeModel,
    value: () => props.value,
    allowClear: () => props.allowClear ?? false,
    favorites: () => (stars() ? prefs?.favorites() : undefined),
    usage: () => prefs?.usage(),
    recents: () => prefs?.recents(),
    labels: () => ({
      favorites: language.t("model.group.favorites"),
      auto: language.t("model.group.auto"),
      recommended: language.t("model.group.recommended"),
      mostUsed: language.t("model.group.mostUsed"),
    }),
    toggleFavorite: (providerID, modelID) => prefs?.toggleFavorite(providerID, modelID),
    onSelect: (providerID, modelID) => props.onSelect(providerID, modelID),
    close() {
      setOpen(false)
      props.onPick?.()
    },
    cancel,
  })

  function cancel() {
    if (!open()) return
    setOpen(false)
    props.onCancel?.()
  }

  // Registered before the popover mounts, so a slash-command open restores the prompt before the popover's Escape.
  const onTrigger = (event: Event) => {
    const source = (event as CustomEvent<{ source?: string }>).detail?.source
    if (source !== props.trigger || props.blocked) return
    openOrAct(true)
  }
  const onEscape = (e: KeyboardEvent) => {
    if (!open() || e.key !== "Escape") return
    e.preventDefault()
    e.stopImmediatePropagation()
    cancel()
  }
  const viewActive = useViewActive()
  createEffect(() => {
    if (props.blocked || !viewActive()) {
      setOpen(false)
      return
    }
    window.addEventListener("openModelPicker", onTrigger)
    window.addEventListener("keydown", onEscape, true)
    onCleanup(() => {
      window.removeEventListener("openModelPicker", onTrigger)
      window.removeEventListener("keydown", onEscape, true)
    })
  })

  const triggerLabel = () =>
    failure() ??
    buildTriggerLabel(
      activeModel()?.name,
      activeModel()?.providerID,
      props.value,
      props.allowClear ?? false,
      props.clearLabel ?? "",
      // While the catalog loads, show the prompt instead of "No providers".
      hasProviders() || !props.models,
      {
        select: props.placeholder ?? language.t("dialog.model.select.title"),
        noProviders: language.t("dialog.model.noProviders"),
        notSet: language.t("dialog.model.notSet"),
      },
    )
  const label = () => props.label ?? language.t("dialog.model.select.title")
  const controlLabel = () => `${label()}: ${triggerLabel()}`
  const searchLabel = () => `${controlLabel()}. ${language.t("dialog.model.search.placeholder")}`
  const describedBy = () => (props.description ? descriptionID : undefined)
  const dataLabel = () => freeDataLabel(language.t("model.tag.free"), language.t("model.tag.dataCollected"))
  const activeCollectsData = () => {
    const model = activeModel()
    return !!model && isDataCollectedModel(model)
  }
  const preview = () => tree.previewModel() ?? activeModel() ?? null
  const activeOptionID = () =>
    tree.browsing() && tree.nodeMap().has(tree.selectedKey()) ? optionID(tree.selectedKey()) : undefined
  const toggleExpanded = () => {
    if (expanded()) tree.clearPreview()
    if (!props.collapsed) vscode.setModelSelectorExpanded(!expanded())
    requestAnimationFrame(() => {
      tree.focusSearch()
      tree.scrollToSelection()
    })
  }

  return (
    <>
      <Show when={props.description}>
        <span id={descriptionID} class="model-selector-assistive">
          {props.description}
        </span>
      </Show>
      <Tooltip value={activeModel()?.id ?? triggerLabel()} placement="top" openDelay={0} disabled={!activeModel()}>
        <PopupSelector
          expanded={expanded()}
          preferredWidth={350}
          preferredExpandedWidth={450}
          preferredHeight={300}
          preferredExpandedHeight={800}
          minHeight={200}
          placement={props.placement ?? "top-start"}
          deferDismiss={props.deferDismiss}
          portal={props.portal}
          open={open()}
          onOpenChange={openOrAct}
          triggerAs={Button}
          triggerProps={{
            variant: "secondary",
            size: "normal",
            get disabled() {
              return props.blocked || (!canOpen() && !(failure() && props.onFailureAction))
            },
            get ["aria-label"]() {
              return controlLabel()
            },
            get ["aria-describedby"]() {
              return describedBy()
            },
          }}
          trigger={
            <>
              <span class="model-selector-trigger-label" title={failure()}>
                {triggerLabel()}
              </span>
              <Show when={activeCollectsData()}>
                <Tooltip value={dataLabel()} placement="top" openDelay={0}>
                  <span class="model-selector-trigger-free-data" aria-label={dataLabel()}>
                    <Icon name="book-open-check" size="small" />
                  </span>
                </Tooltip>
              </Show>
              <svg
                class="model-selector-trigger-chevron"
                width="10"
                height="10"
                viewBox="0 0 16 16"
                fill="currentColor"
              >
                <path d="M8 4l4 5H4l4-5z" />
              </svg>
            </>
          }
          class={`model-selector-popover${expanded() ? " model-selector-popover--expanded" : ""}`}
        >
          {(bodyH) => {
            const [previewHeight, setPreviewHeight] = createSignal<number>()
            const [ready, setReady] = createSignal(false)
            // The flex split reserves the preview's space. Mount its contents after positioning, before first paint.
            const frame = requestAnimationFrame(() => setReady(true))
            onCleanup(() => cancelAnimationFrame(frame))
            createEffect(() => {
              if (expanded()) bodyH()
              setPreviewHeight(undefined)
            })
            return (
              <div
                onKeyDown={tree.handleKeyDown}
                class={`model-selector-body${expanded() ? " model-selector-body--expanded" : ""}`}
                style={{ height: `${bodyH()}px` }}
                ref={(el) => (refs.body = el)}
              >
                <div class="model-selector-search-wrapper" ref={(el) => (refs.wrapper = el)}>
                  <input
                    ref={tree.setSearchRef}
                    data-autofocus
                    class="model-selector-search"
                    type="text"
                    role="combobox"
                    aria-label={searchLabel()}
                    aria-describedby={describedBy()}
                    aria-autocomplete="list"
                    aria-haspopup="tree"
                    aria-expanded={open()}
                    aria-controls={listID}
                    aria-activedescendant={activeOptionID()}
                    placeholder={language.t("dialog.model.search.placeholder")}
                    value={tree.search()}
                    onInput={(e) => tree.input(e.currentTarget.value)}
                    onMouseDown={(e) => {
                      const input = e.currentTarget
                      if (input.selectionStart !== input.selectionEnd || input.selectionStart !== input.value.length)
                        tree.caret()
                    }}
                  />
                  <Show when={!props.collapsed}>
                    <Tooltip
                      value={expanded() ? language.t("dialog.model.collapse") : language.t("dialog.model.expand")}
                      placement="top"
                    >
                      <IconButton
                        icon={expanded() ? "collapse" : "expand"}
                        size="small"
                        variant="ghost"
                        aria-label={
                          expanded() ? language.t("dialog.model.collapse") : language.t("dialog.model.expand")
                        }
                        aria-expanded={expanded()}
                        aria-controls={previewID}
                        onClick={toggleExpanded}
                      />
                    </Tooltip>
                  </Show>
                </div>

                <div
                  id={listID}
                  class="model-selector-list"
                  role="tree"
                  aria-label={label()}
                  ref={tree.setListRef}
                  onMouseMove={tree.pointerMove}
                >
                  <Show when={tree.groups().length === 0}>
                    <div class="model-selector-empty" role="status" aria-live="polite">
                      {language.t("dialog.model.empty")}
                    </div>
                  </Show>

                  <Show when={tree.nodes().length > 0}>
                    <Virtualizer
                      ref={tree.setVirtualizer}
                      data={tree.keys()}
                      keepMounted={tree.mounted()}
                      bufferSize={120}
                      itemSize={30}
                    >
                      {(key) => (
                        <Show when={tree.nodeMap().get(key)} keyed>
                          {(node) => (
                            <ModelSelectorNode
                              node={node}
                              tree={tree}
                              optionID={optionID}
                              expanded={expanded()}
                              allowClear={props.allowClear ?? false}
                              clearLabel={props.clearLabel}
                              unset={!props.value?.providerID}
                              stars={stars()}
                              dataLabel={dataLabel()}
                            />
                          )}
                        </Show>
                      )}
                    </Virtualizer>
                  </Show>
                </div>

                <Show when={expanded()}>
                  <div
                    class="model-selector-splitter"
                    ref={(el) => (refs.splitter = el)}
                    onPointerDown={(e) =>
                      refs.preview && dragSplitter(e, refs.preview.offsetHeight, setPreviewHeight, () =>
                        refs.body ? refs.body.offsetHeight - chrome() - 80 : undefined,
                      )
                    }
                  />
                </Show>
                <div
                  id={previewID}
                  ref={(el) => (refs.preview = el)}
                  aria-hidden={!expanded()}
                  class={`model-selector-preview${expanded() ? " model-selector-preview--visible" : ""}`}
                  style={previewHeight() === undefined ? {} : { flex: `0 0 ${previewHeight()}px` }}
                >
                  <Show when={expanded() && ready()}>
                    <ModelPreview
                      model={preview()}
                      models={visibleModels()}
                      favorites={stars()}
                      description={props.descriptionRenderer}
                    />
                  </Show>
                </div>
              </div>
            )
          }}
        </PopupSelector>
      </Tooltip>
    </>
  )
}

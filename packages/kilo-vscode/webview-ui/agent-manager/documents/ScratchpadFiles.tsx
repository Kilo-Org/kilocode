import { createMemo, createSignal, Show, type Component } from "solid-js"
import { FileIcon } from "@kilocode/kilo-ui/file-icon"
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { List } from "@kilocode/kilo-ui/list"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useLanguage } from "../../src/context/language"
import { revealLabelKey } from "../orphans/dialog-logic"
import type { createAgentDocuments } from "./inspector"

export const ScratchpadFiles: Component<{
  inspector: ReturnType<typeof createAgentDocuments>
  onPick: () => void
}> = (props) => {
  const { t } = useLanguage()
  const [query, setQuery] = createSignal("")
  const [notice, setNotice] = createSignal<string>()
  const pad = props.inspector.scratchpad
  const docs = props.inspector.documents
  const pinned = createMemo(
    () =>
      new Set(
        docs
          .tabs()
          .filter((tab) => !tab.preview)
          .map((tab) => tab.file),
      ),
  )
  const pick = (file: string | undefined) => {
    if (!file) return
    docs.preview(pad.path(file), pad.session())
    props.onPick()
  }
  const label = revealLabelKey(navigator.userAgent)

  return (
    <section
      class="am-scratchpad search-menu"
      aria-label={t("agentManager.documents.scratchpad")}
      data-agent-manager-native-text-shortcuts
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.isComposing || !query()) return
        event.preventDefault()
        event.stopPropagation()
        setQuery("")
        event.currentTarget.querySelector("input")?.focus()
      }}
      onDblClick={(event) => {
        // Single click previews in the shared preview tab; double click keeps the file open in its own tab.
        const file = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-slot=list-item]") : null
        if (!file?.dataset.key) return
        docs.open(pad.path(file.dataset.key), pad.session())
      }}
    >
      <div class="am-scratchpad-header">
        <span>
          {props.inspector.owners().length ? t("agentManager.hoverCard.files") : t("agentManager.documents.scratchpad")}
        </span>
        <span class="am-document-count">{pad.files().length}</span>
        <Show when={pad.directory()}>
          <Tooltip value={t(label)} placement="bottom">
            <IconButton icon="folder" size="small" variant="ghost" label={t(label)} onClick={pad.reveal} />
          </Tooltip>
        </Show>
      </div>
      <Show
        when={pad.files().length}
        fallback={<div class="am-scratchpad-empty">{t("agentManager.documents.scratchpadEmpty")}</div>}
      >
        <List<string>
          items={pad.files()}
          key={(file) => file}
          current={pad.active()}
          search={{ placeholder: t("ui.sessionReviewV2.filterFiles"), autofocus: false }}
          filter={query()}
          onFilter={setQuery}
          noInitialSelection={!query()}
          emptyMessage={t("chat.search.noResults")}
          onMove={setNotice}
          onSelect={pick}
        >
          {(file) => {
            const index = file.lastIndexOf("/") + 1
            return (
              <span class="search-menu-row" title={file} aria-current={pad.active() === file ? "true" : undefined}>
                <FileIcon node={{ path: file, type: "file" }} class="am-document-tab-icon" />
                <span class="am-scratchpad-path" dir="ltr">
                  <span>{file.slice(0, index)}</span>
                  {file.slice(index)}
                </span>
                <Show when={pinned().has(pad.path(file))}>
                  <Icon name="pin" size="small" aria-label={t("agentManager.tab.pinned")} />
                </Show>
              </span>
            )
          }}
        </List>
        <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {notice()}
        </div>
      </Show>
    </section>
  )
}

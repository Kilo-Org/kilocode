import { Show, type Accessor, type Component } from "solid-js"
import { Select } from "@kilocode/kilo-ui/select"
import { DocumentPanel } from "../../documents/DocumentPanel"
import { useLanguage } from "../../src/context/language"
import type { createAgentDocuments } from "./inspector"
import { ScratchpadFiles } from "./ScratchpadFiles"

interface Props {
  inspector: ReturnType<typeof createAgentDocuments>
  onClosePanel: () => void
  onSendAll?: () => void
  activeTerminalId?: string
  visible: Accessor<boolean>
}

export const DocumentPanelHost: Component<Props> = (props) => (
  <DocumentPanel
    sourcePicker={<ScratchpadSource inspector={props.inspector} />}
    commentScope={props.inspector.commentScope}
    fileList={
      props.inspector.scratchpad.available()
        ? (onPick) => <ScratchpadFiles inspector={props.inspector} onPick={onPick} />
        : undefined
    }
    activeFileListed={!!props.inspector.scratchpad.active()}
    tabs={props.inspector.documents.tabs}
    active={props.inspector.documents.active}
    getData={props.inspector.documents.document}
    comments={props.inspector.comments.comments()}
    onCommentsChange={props.inspector.comments.setComments}
    onSelect={props.inspector.documents.select}
    onPin={props.inspector.documents.pin}
    onClose={props.inspector.documents.close}
    onCloseOthers={props.inspector.documents.closeOthers}
    onReorder={props.inspector.documents.reorder}
    onOpenFile={props.inspector.openFile}
    onCopyPath={props.inspector.copyPath}
    onClosePanel={props.onClosePanel}
    onSendAll={props.onSendAll}
    activeTerminalId={props.activeTerminalId}
    visible={props.visible}
  />
)

const ScratchpadSource: Component<Pick<Props, "inspector">> = (props) => {
  const { t } = useLanguage()
  const inspector = props.inspector
  const owners = inspector.owners
  const title = (id: string) => inspector.title(id) || t("agentManager.session.untitled")
  const label = (id: string) => {
    const name = title(id)
    return owners().some((other) => other !== id && title(other) === name) ? `${name} · ${id.slice(-6)}` : name
  }
  return (
    <Show when={owners()[0]}>
      {(first) => (
        <div class="am-scratchpad-source">
          <span>{t("agentManager.documents.scratchpad")}</span>
          <Show when={owners().length > 1} fallback={<span title={title(first())}>{title(first())}</span>}>
            <Select
              aria-label={t("agentManager.documents.scratchpad")}
              options={owners()}
              current={inspector.scratchpad.session()}
              placeholder={t("dialog.model.select")}
              label={label}
              size="small"
              onSelect={(id) => id && inspector.choose(id)}
            />
          </Show>
        </div>
      )}
    </Show>
  )
}

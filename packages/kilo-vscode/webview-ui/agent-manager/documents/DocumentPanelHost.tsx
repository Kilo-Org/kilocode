import type { Accessor, Component } from "solid-js"
import { DocumentPanel } from "../../documents/DocumentPanel"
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

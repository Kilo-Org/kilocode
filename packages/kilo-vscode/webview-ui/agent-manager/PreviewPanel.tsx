import { ImagePreviewContent } from "@kilocode/kilo-ui/image-preview"
import { Icon, type IconProps } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { MermaidDiagramContent } from "@kilocode/kilo-ui/mermaid-diagram"
import { Match, Show, Switch, type Accessor, type Component } from "solid-js"
import { useLanguage } from "../src/context/language"
import type { ActivePreview, PreviewKind, PreviewState } from "./preview"

interface Props {
  preview: Accessor<ActivePreview | undefined>
  visible: Accessor<boolean>
  onClose: () => void
}

const icons: Record<PreviewKind, IconProps["name"]> = {
  image: "photo",
  mermaid: "eye",
}

export function previewIcon(kind: PreviewKind | undefined): IconProps["name"] {
  return kind ? icons[kind] : "photo"
}

function PreviewContent(props: {
  preview: ActivePreview
  onClose: () => void
  focusScope: () => Element | null | undefined
}) {
  const { t } = useLanguage()
  return (
    <Switch>
      <Match when={props.preview.kind === "image" ? props.preview : undefined}>
        {(preview) => <ImagePreviewContent src={preview().src} alt={preview().alt} />}
      </Match>
      <Match when={props.preview.kind === "mermaid" ? props.preview : undefined}>
        {(preview) => (
          <MermaidDiagramContent
            svg={() => preview().svg}
            labels={{
              zoom: preview().title,
              zoomIn: t("ui.mermaid.zoomIn"),
              zoomOut: t("ui.mermaid.zoomOut"),
              zoomReset: t("ui.mermaid.zoomReset"),
            }}
            onClose={props.onClose}
            focusScope={props.focusScope}
          />
        )}
      </Match>
    </Switch>
  )
}

export const PreviewPanelHost: Component<{ state: PreviewState; visible: Accessor<boolean> }> = (props) => (
  <Show when={props.state.preview()}>
    <PreviewPanel preview={props.state.preview} visible={props.visible} onClose={props.state.close} />
  </Show>
)

export const PreviewPanel: Component<Props> = (props) => {
  const { t } = useLanguage()
  let section: HTMLElement | undefined
  return (
    <section
      ref={section}
      class="am-preview-panel"
      classList={{ "am-preview-panel-visible": props.visible() }}
      aria-label={props.preview()?.title}
      aria-hidden={!props.visible()}
      inert={!props.visible()}
    >
      <Show when={props.preview()}>
        {(preview) => (
          <>
            <header class="am-preview-header">
              <div class="am-preview-heading">
                <Icon name={previewIcon(preview().kind)} size="small" />
                <span class="am-preview-title">{preview().title}</span>
              </div>
              <IconButton
                icon="close"
                size="small"
                variant="ghost"
                class="am-preview-close"
                type="button"
                label={t("ui.common.close")}
                onClick={props.onClose}
              />
            </header>
            <div class="am-preview-body">
              <PreviewContent preview={preview()} onClose={props.onClose} focusScope={() => section} />
            </div>
          </>
        )}
      </Show>
    </section>
  )
}

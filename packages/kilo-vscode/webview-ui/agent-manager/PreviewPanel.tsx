import { ImagePreviewContent } from "@kilocode/kilo-ui/image-preview"
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Match, Show, Switch, type Accessor, type Component } from "solid-js"
import { useLanguage } from "../src/context/language"
import type { ActivePreview, PreviewState } from "./preview"

interface Props {
  preview: Accessor<ActivePreview | undefined>
  visible: Accessor<boolean>
  onClose: () => void
}

function PreviewContent(props: { preview: ActivePreview }) {
  return (
    <Switch>
      <Match when={props.preview.kind === "image" ? props.preview : undefined}>
        {(preview) => <ImagePreviewContent src={preview().src} alt={preview().alt} />}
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
  return (
    <section
      class="am-preview-panel"
      classList={{ "am-preview-panel-visible": props.visible() }}
      aria-label={props.preview()?.title ?? t("ui.imagePreview.alt")}
      aria-hidden={!props.visible()}
      inert={!props.visible()}
    >
      <Show when={props.preview()}>
        {(preview) => (
          <>
            <header class="am-preview-header">
              <div class="am-preview-heading">
                <Icon name="photo" size="small" />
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
              <PreviewContent preview={preview()} />
            </div>
          </>
        )}
      </Show>
    </section>
  )
}

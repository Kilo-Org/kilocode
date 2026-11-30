import { Icon } from "@kilocode/kilo-ui/icon"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import type { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { Show } from "solid-js"
import { useLanguage } from "../context/language"

export function RecapBanner(props: { recap: KiloRecapRpc.State; onDismiss: () => void }) {
  const language = useLanguage()
  const generating = () => props.recap.status === "generating"
  const text = () => (generating() ? language.t("session.recap.generating") : (props.recap.text ?? ""))

  return (
    <div class="session-recap-banner" role="status" data-component="v2-recap" data-status={props.recap.status}>
      <span class="session-recap-icon" aria-hidden="true">
        <Show when={generating()} fallback={<Icon name="history" size="small" />}>
          <Spinner class="session-recap-spinner" />
        </Show>
      </span>
      <span class="session-recap-body">
        <span class="session-recap-label">{language.t("session.recap.label")}: </span>
        <span class="session-recap-text">{text()}</span>
      </span>
      <button
        type="button"
        class="session-recap-dismiss"
        onClick={() => props.onDismiss()}
        title={language.t("session.recap.dismiss")}
        aria-label={language.t("session.recap.dismiss")}
      >
        <Icon name="close-small" size="small" />
      </button>
    </div>
  )
}

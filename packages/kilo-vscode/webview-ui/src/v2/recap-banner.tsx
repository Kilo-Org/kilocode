import { Icon } from "@kilocode/kilo-ui/icon"
import type { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { useLanguage } from "../context/language"

export function RecapBanner(props: { recap: KiloRecapRpc.State; onDismiss: () => void }) {
  const language = useLanguage()

  return (
    <div class="session-recap-banner" role="status" data-component="v2-recap" data-status={props.recap.status}>
      <span class="session-recap-icon" aria-hidden="true">
        <Icon name="history" size="small" />
      </span>
      <span class="session-recap-body">
        <span class="session-recap-label">{language.t("session.recap.label")}: </span>
        <span class="session-recap-text">{props.recap.text}</span>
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

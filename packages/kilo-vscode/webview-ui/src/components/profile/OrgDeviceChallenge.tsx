import { Component, createSignal, onCleanup } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Card } from "@kilocode/kilo-ui/card"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useVSCode } from "../../context/vscode"
import { useLanguage } from "../../context/language"

export interface OrgDeviceChallengeProps {
  url: string
  completeUrl?: string
  code: string
  /** Epoch milliseconds after which the code no longer works. */
  expiresAt: number
  onCancel: () => void
}

/**
 * The device code an organization switch waits on. The host already opened the approval page; this card shows the
 * code to confirm there, reopens the page, and cancels the switch.
 */
export const OrgDeviceChallenge: Component<OrgDeviceChallengeProps> = (props) => {
  const vscode = useVSCode()
  const language = useLanguage()
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))

  const remaining = () => {
    const seconds = Math.max(0, Math.ceil((props.expiresAt - now()) / 1000))
    return `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, "0")}`
  }

  const copy = () => {
    const clipboard = navigator.clipboard
    if (!clipboard?.writeText) return
    void clipboard.writeText(props.code).then(
      () => showToast({ variant: "success", title: language.t("deviceAuth.toast.codeCopied") }),
      () => undefined,
    )
  }

  return (
    <Card
      class="org-device-challenge"
      style={{ display: "flex", "flex-direction": "column", gap: "8px", margin: "8px 0 0 0" }}
    >
      <p
        role="status"
        style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--vscode-foreground)", margin: 0 }}
      >
        {language.t("profile.policyOrganization.challenge")}
      </p>
      <Button
        variant="secondary"
        class="org-device-challenge-code"
        onClick={copy}
        aria-label={`${language.t("deviceAuth.action.clickToCopy")}: ${props.code}`}
        title={language.t("deviceAuth.action.clickToCopy")}
        style={{
          "font-size": "var(--kilo-font-size-18)",
          "font-weight": "700",
          "font-family": "var(--vscode-editor-font-family, monospace)",
          "letter-spacing": "3px",
          width: "100%",
        }}
      >
        {props.code}
      </Button>
      <p
        class="org-device-challenge-expiry"
        style={{ "font-size": "var(--kilo-font-size-11)", color: "var(--vscode-descriptionForeground)", margin: 0 }}
      >
        {language.t("profile.policyOrganization.challengeExpires", { time: remaining() })}
      </p>
      <div style={{ display: "flex", gap: "8px" }}>
        <Button
          class="org-device-challenge-open"
          variant="primary"
          size="small"
          onClick={() => vscode.postMessage({ type: "openExternal", url: props.completeUrl ?? props.url })}
        >
          {language.t("deviceAuth.action.openBrowser")}
        </Button>
        <Button class="org-device-challenge-cancel" variant="ghost" size="small" onClick={props.onCancel}>
          {language.t("common.cancel")}
        </Button>
      </div>
    </Card>
  )
}

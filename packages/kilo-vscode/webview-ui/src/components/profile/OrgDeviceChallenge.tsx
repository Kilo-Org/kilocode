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
    void navigator.clipboard.writeText(props.code)
    showToast({ variant: "success", title: language.t("deviceAuth.toast.codeCopied") })
  }

  return (
    <Card
      class="org-device-challenge"
      role="status"
      style={{ display: "flex", "flex-direction": "column", gap: "8px", margin: "8px 0 0 0" }}
    >
      <p style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--vscode-foreground)", margin: 0 }}>
        {language.t("profile.policyOrganization.challenge")}
      </p>
      <button
        type="button"
        class="org-device-challenge-code"
        onClick={copy}
        title={language.t("deviceAuth.action.clickToCopy")}
        style={{
          background: "var(--vscode-input-background)",
          border: "1px solid var(--vscode-focusBorder, var(--vscode-panel-border))",
          "border-radius": "4px",
          padding: "8px",
          color: "var(--vscode-input-foreground)",
          "font-size": "var(--kilo-font-size-18)",
          "font-weight": "700",
          "font-family": "var(--vscode-editor-font-family, monospace)",
          "letter-spacing": "3px",
          cursor: "pointer",
        }}
      >
        {props.code}
      </button>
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

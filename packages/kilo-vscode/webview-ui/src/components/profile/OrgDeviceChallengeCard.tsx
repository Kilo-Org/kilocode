// The device challenge of an organization switch that needs the user's approval in their own browser (SSO, e.g.
// from a remote workspace): the browser already opened the prefilled page; this card reopens it, copies the code,
// counts down to its expiry, and cancels. The current account stays active meanwhile.
import { Component, Show, createSignal, onCleanup } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Card } from "@kilocode/kilo-ui/card"
import { showToast } from "@kilocode/kilo-ui/toast"
import { useLanguage } from "../../context/language"

interface OrgDeviceChallengeCardProps {
  url: string
  completeUrl?: string
  code: string
  /** Absolute expiry (epoch ms) of the challenge, when the server reported one. */
  expiresAt?: number
  onOpen: (url: string) => void
  onCancel: () => void
}

const remaining = (expiresAt: number) => Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, "0")}`

const OrgDeviceChallengeCard: Component<OrgDeviceChallengeCardProps> = (props) => {
  const language = useLanguage()
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))
  const left = () => {
    now()
    return props.expiresAt === undefined ? undefined : remaining(props.expiresAt)
  }
  const copy = () =>
    navigator.clipboard
      .writeText(props.code)
      .then(() => showToast({ variant: "success", title: language.t("deviceAuth.toast.codeCopied") }))
      .catch(() => undefined)

  return (
    <Card>
      <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
        <p role="status" style={{ "font-size": "var(--kilo-font-size-13)", margin: 0 }}>
          {language.t("profile.organization.waiting")}
        </p>
        <p style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--vscode-descriptionForeground)", margin: 0 }}>
          {language.t("deviceAuth.step1")} {props.url}
        </p>
        <p style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--vscode-descriptionForeground)", margin: 0 }}>
          {language.t("deviceAuth.step2")}{" "}
          <code style={{ "font-family": "var(--vscode-editor-font-family)", "letter-spacing": "2px" }}>{props.code}</code>
        </p>
        <div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
          <Button
            variant="primary"
            size="small"
            disabled={left() === 0}
            onClick={() => props.onOpen(props.completeUrl ?? props.url)}
          >
            {language.t("deviceAuth.action.openBrowser")}
          </Button>
          <Button variant="secondary" size="small" disabled={left() === 0} onClick={copy}>
            {language.t("deviceAuth.action.clickToCopy")}
          </Button>
          <Button variant="ghost" size="small" onClick={() => props.onCancel()}>
            {language.t("common.cancel")}
          </Button>
          <Show when={left() === undefined ? undefined : clock(left() ?? 0)}>
            {(formatted) => (
              <span style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--vscode-descriptionForeground)" }}>
                {language.t("deviceAuth.status.waiting")} ({formatted()})
              </span>
            )}
          </Show>
        </div>
      </div>
    </Card>
  )
}

export default OrgDeviceChallengeCard

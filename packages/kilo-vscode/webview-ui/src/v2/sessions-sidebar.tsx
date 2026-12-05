// The Activity Bar sessions sidebar shown while the chat lives in the Secondary Side Bar. Renders Kilo's
// searchable, grouped session list with live running status, active-session sync, Open in Tab actions, and a
// calm dock indicator that explains where the chat is and lets the user focus or move it in one click.
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { createMemo, createSignal, Match, onCleanup, onMount, Switch } from "solid-js"
import type { ToHost, ToWebview } from "../../../src/protocol"
import { useLanguage } from "../context/language"
import { useVSCode } from "../context/vscode"
import { useV2 } from "./client"
import { SessionList } from "./history"
import { KiloLogo } from "./welcome"

export function SessionsSidebar() {
  const v2 = useV2()
  const language = useLanguage()
  const vscode = useVSCode()
  const [activeSessionId, setActiveSessionId] = createSignal<string>()
  const [chatSide, setChatSide] = createSignal<"left" | "right">("right")

  const post = (message: ToHost) => vscode.postMessage(message as never)

  onMount(() => {
    const stop = vscode.onMessage((raw) => {
      const message = raw as ToWebview
      if (message.type !== "sessions.state") return
      setActiveSessionId(message.activeSessionId)
      setChatSide(message.chatSide)
    })
    onCleanup(stop)
    post({ type: "sessions.ready" })
  })

  const items = createMemo(() =>
    v2.data.session.list().filter((item) => !item.parentID && item.location.directory === v2.directory),
  )

  const sideLabel = () =>
    language.t(chatSide() === "right" ? "sessions.sidebar.chatRight" : "sessions.sidebar.chatLeft")
  const sideIcon = () => (chatSide() === "right" ? "layout-right-partial" : "layout-left-partial")
  const hereIcon = () => (chatSide() === "right" ? "layout-left-partial" : "layout-right-partial")

  const newSession = () => post({ type: "sessions.new" })
  const open = (sessionID: string) => post({ type: "sessions.open", sessionID })
  const openInTab = (sessionID?: string) => post({ type: "sessions.openInTab", sessionID })
  const focusChat = () => post({ type: "sessions.focusChat" })
  const moveHere = () => post({ type: "sessions.moveChatHere" })

  return (
    <div class="sessions-sidebar">
      <Switch>
        <Match when={v2.loading() && items().length === 0}>
          <div class="sessions-sidebar-loading" role="status">
            <Spinner />
          </div>
        </Match>
        <Match when={items().length === 0}>
          <div class="sessions-sidebar-empty">
            <KiloLogo />
            <button
              type="button"
              class="sessions-sidebar-dock-pill"
              title={language.t("sessions.sidebar.openChat")}
              onClick={focusChat}
            >
              <Icon name={sideIcon()} size="small" />
              <span>{sideLabel()}</span>
            </button>
            <p class="sessions-sidebar-empty-text">{language.t("sessions.sidebar.empty")}</p>
            <Button class="sessions-sidebar-empty-cta" variant="primary" size="normal" icon="plus" onClick={newSession}>
              {language.t("sidebar.session.newSession")}
            </Button>
            <div class="sessions-sidebar-empty-actions">
              <Button variant="ghost" size="small" icon="square-arrow-top-right" onClick={() => openInTab()}>
                {language.t("sessions.sidebar.openInTab")}
              </Button>
              <Button variant="ghost" size="small" icon={hereIcon()} onClick={moveHere}>
                {language.t("sessions.sidebar.moveHere")}
              </Button>
            </div>
          </div>
        </Match>
        <Match when={items().length > 0}>
          <div class="sessions-sidebar-header">
            <Button class="sessions-sidebar-new" variant="secondary" size="normal" icon="plus" onClick={newSession}>
              {language.t("sidebar.session.newSession")}
            </Button>
            <Tooltip value={language.t("sessions.sidebar.openInTab")} placement="bottom">
              <IconButton
                icon="square-arrow-top-right"
                variant="ghost"
                size="normal"
                aria-label={language.t("sessions.sidebar.openInTab")}
                onClick={() => openInTab()}
              />
            </Tooltip>
          </div>
          <div class="sessions-sidebar-body">
            <SessionList onOpen={open} onOpenInTab={openInTab} current={activeSessionId} autofocus={false} />
          </div>
          <div class="sessions-sidebar-footer">
            <button
              type="button"
              class="sessions-sidebar-dock-btn"
              title={language.t("sessions.sidebar.openChat")}
              onClick={focusChat}
            >
              <Icon name={sideIcon()} size="small" />
              <span>{sideLabel()}</span>
            </button>
            <Button class="sessions-sidebar-move-btn" variant="ghost" size="small" onClick={moveHere}>
              {language.t("sessions.sidebar.moveHere")}
            </Button>
          </div>
        </Match>
      </Switch>
    </div>
  )
}

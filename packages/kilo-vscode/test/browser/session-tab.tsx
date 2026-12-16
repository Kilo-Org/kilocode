import "@kilocode/kilo-ui/styles"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { description, type Activity } from "../../webview-ui/agent-manager/v2/activity"
import { SessionTab } from "../../webview-ui/src/components/chat/SessionTab"
import { useLanguage } from "../../webview-ui/src/context/language"
import { ShellBase } from "../../webview-ui/src/v2/shell-base"

function Tabs() {
  const { t } = useLanguage()
  const [state, setState] = createSignal<Activity>("idle")
  document.addEventListener("activity", (event) => setState((event as CustomEvent<Activity>).detail))
  return ["Worker", "Chat"].map((title, index) => (
    <SessionTab
      role="tab"
      title={title}
      active={index === 0}
      workerId={index === 0 ? "ses_worker" : undefined}
      pinned={index === 0}
      pinnedLabel={t("agentManager.tab.pinned")}
      state={state()}
      stateLabel={t(description(state()))}
      closeTitle="Close"
      closeLabel="Close tab"
      onSelect={() => {}}
      onClose={() => {}}
    />
  ))
}

render(
  () => (
    <ShellBase>
      <Tabs />
    </ShellBase>
  ),
  document.body,
)

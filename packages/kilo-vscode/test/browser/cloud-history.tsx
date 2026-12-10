/** @jsxImportSource solid-js */
import { OpenCode } from "@opencode/client"
import { render } from "solid-js/web"
import { LanguageContext } from "../../webview-ui/src/context/language"
import { dict } from "../../webview-ui/src/i18n/en"
import type { V2 } from "../../webview-ui/src/v2/client"
import { CloudSessionList } from "../../webview-ui/src/v2/CloudSessionList"

const language = {
  locale: () => "en" as const,
  userOverride: () => "" as const,
  setLocale: () => {},
  t: (key: string) => dict[key as keyof typeof dict] ?? key,
}
const scope = {
  api: OpenCode.make({ baseUrl: location.origin }),
  directory: "/workspace",
  connection: { status: () => "connected" },
  data: {
    on(name: string, handler: EventListener) {
      window.addEventListener(name, handler)
      return () => window.removeEventListener(name, handler)
    },
  },
} as unknown as V2

render(
  () => (
    <LanguageContext.Provider value={language}>
      <CloudSessionList scope={scope} onOpen={(id) => document.body.setAttribute("data-open", id)} />
    </LanguageContext.Provider>
  ),
  document.getElementById("app")!,
)

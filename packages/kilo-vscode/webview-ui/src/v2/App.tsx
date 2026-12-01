// The v2 sidebar: the shared webview providers with the v2 data layer. The Settings and Profile panels have their
// own entry (`webview-ui/settings`), so this bundle carries only the chat transcript and its content. Subagent tabs
// and the Activity Bar sessions view load the same bundle with their own root views.
import { Show } from "solid-js"
import { SpeechToTextStatusProvider } from "../components/speech-to-text/status"
import { NotificationsProvider } from "../context/notifications"
import { WorkStyleProvider } from "../context/work-style"
import { IndexingProvider } from "../context/indexing"
import { KiloEmbeddingModelsProvider } from "../context/kilo-embedding-models"
import { Chat } from "./chat"
import { V2Provider } from "./client"
import { SessionsSidebar } from "./sessions-sidebar"
import { WebviewShell } from "./shell"
import { SubagentViewer } from "./subagent-viewer"
import "../styles/chat.css"

export default function App(props: { directory: string; view: string }) {
  return (
    <WebviewShell>
      <V2Provider directory={props.directory}>
        <Show
          when={props.view === "sessions"}
          fallback={
            <KiloEmbeddingModelsProvider>
              <IndexingProvider>
                <NotificationsProvider>
                  <SpeechToTextStatusProvider>
                    <div class="container">
                      <WorkStyleProvider>
                        <Show when={props.view === "subagent"} fallback={<Chat />}>
                          <SubagentViewer />
                        </Show>
                      </WorkStyleProvider>
                    </div>
                  </SpeechToTextStatusProvider>
                </NotificationsProvider>
              </IndexingProvider>
            </KiloEmbeddingModelsProvider>
          }
        >
          <div class="container">
            <SessionsSidebar />
          </div>
        </Show>
      </V2Provider>
    </WebviewShell>
  )
}

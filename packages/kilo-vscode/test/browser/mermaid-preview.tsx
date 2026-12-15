import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { MarkedProvider } from "@kilocode/kilo-ui/context/marked"
import { PreviewHostProvider, type PreviewRequest } from "@kilocode/kilo-ui/context/preview"
import { Markdown } from "@kilocode/kilo-ui/markdown"

const text = "```mermaid\ngraph TD\nA[Start] --> B[Finish]\n```"
const [opened, setOpened] = createSignal<PreviewRequest[]>([])

render(
  () => (
    <MarkedProvider>
      <div class="host">
        <PreviewHostProvider
          value={{
            openPreview: (preview) => {
              setOpened([...opened(), preview])
              return true
            },
          }}
        >
          <Markdown text={text} cacheKey="host" />
        </PreviewHostProvider>
      </div>
      <div class="plain">
        <Markdown text={text} cacheKey="plain" />
      </div>
      <pre id="opened">{JSON.stringify(opened())}</pre>
    </MarkedProvider>
  ),
  document.body,
)

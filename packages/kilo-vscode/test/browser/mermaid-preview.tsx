import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { MarkedProvider } from "@kilocode/kilo-ui/context/marked"
import { PreviewHostProvider, type PreviewRequest } from "@kilocode/kilo-ui/context/preview"
import { Markdown } from "@kilocode/kilo-ui/markdown"
import { MermaidDiagramContent } from "@kilocode/kilo-ui/mermaid-diagram"

const text = "```mermaid\ngraph TD\nA[Start] --> B[Finish]\n```"
const malicious = `<svg xmlns="http://www.w3.org/2000/svg" onload="window.__mermaidXss = true"><rect data-safe="true" /><script>window.__mermaidXss = true</script></svg>`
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
      <div class="malicious">
        <MermaidDiagramContent
          svg={() => malicious}
          labels={{ zoom: "Zoom", zoomIn: "Zoom in", zoomOut: "Zoom out", zoomReset: "Reset zoom" }}
        />
      </div>
      <pre id="opened">{JSON.stringify(opened())}</pre>
    </MarkedProvider>
  ),
  document.body,
)

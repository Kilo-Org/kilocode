/** @jsxImportSource solid-js */
import "@kilocode/kilo-ui/styles"
import { FileDiff } from "@pierre/diffs"
import { ToolRegistry } from "@kilocode/kilo-ui/message-part"
import { createSignal } from "solid-js"
import { Virtualizer } from "virtua/solid"
import { editedFile } from "../../../kilo-ui/test/fixtures"
import { mountRich } from "../../../kilo-ui/test/harness"
import "../../webview-ui/src/styles/chat-layout.css"

const counts = { cleanUp: 0, render: 0, rerender: 0 }
;(window as unknown as { __counts: typeof counts }).__counts = counts

const origCleanUp = FileDiff.prototype.cleanUp
FileDiff.prototype.cleanUp = function (...args: Parameters<FileDiff["cleanUp"]>) {
  counts.cleanUp++
  return origCleanUp.apply(this, args)
}
const origRender = FileDiff.prototype.render
FileDiff.prototype.render = function (...args: Parameters<FileDiff["render"]>) {
  counts.render++
  return origRender.apply(this, args)
}
const origRerender = FileDiff.prototype.rerender
FileDiff.prototype.rerender = function (...args: Parameters<FileDiff["rerender"]>) {
  counts.rerender++
  return origRerender.apply(this, args)
}

function makePage(page: number) {
  return Array.from({ length: 18 }, (_, i) => `p${page}_${i}`)
}

function Transcript() {
  const [keys, setKeys] = createSignal(makePage(0))
  const [shift, setShift] = createSignal(false)
  const [growth, setGrowth] = createSignal(0)
  let page = 1
  const Edit = ToolRegistry.render("edit")!
  let scroller!: HTMLDivElement

  const prepend = () => {
    const next = makePage(page++)
    setShift(true)
    setKeys((prev) => [...next, ...prev])
  }

  return (
    <>
      <button onClick={() => setGrowth((n) => n + 80)}>Resize</button>
      <button onClick={prepend}>Prepend</button>
      <div ref={scroller} class="message-list" style={{ height: "400px", width: "700px", overflow: "auto" }}>
        <div class="message-list-turns">
          <Virtualizer data={keys()} scrollRef={scroller} shift={shift()} bufferSize={520} itemSize={260}>
            {(key) => (
              <div data-row-key={key}>
                {key === "p0_16" ? (
                  <Edit
                    tool="edit"
                    partID="edit-prepend"
                    input={{ path: editedFile.file }}
                    metadata={{ files: [editedFile] }}
                    status="completed"
                    output=""
                    attachments={[]}
                    forceOpen
                  />
                ) : (
                  <div style={{ height: key === "p0_8" ? `${40 + growth()}px` : "40px" }}>Row {key}</div>
                )}
              </div>
            )}
          </Virtualizer>
        </div>
      </div>
    </>
  )
}

mountRich(() => <Transcript />)

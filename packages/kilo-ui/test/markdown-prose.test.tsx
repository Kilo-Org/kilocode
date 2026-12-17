import { expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Markdown } from "../src/components/markdown"
import { mountRich, waitFor } from "./harness"

test("streaming prose reuses the paragraph until formatting and entities arrive", async () => {
  const [text, setText] = createSignal("The result")
  const [live, setLive] = createSignal(true)
  const view = mountRich(() => <Markdown text={text()} streaming={live()} cacheKey="prose" />)
  try {
    const paragraph = await waitFor(() => view.host.querySelector("p"))
    const original = paragraph.firstChild
    setText("The result so far")
    await waitFor(() => paragraph.textContent === text())
    expect(view.host.querySelector("p")?.firstChild).toBe(original)
    setText(`${text()}: **ok** &amp; &lt;img&gt;`)
    const strong = await waitFor(() => view.host.querySelector("strong"))
    expect(strong.textContent).toBe("ok")
    expect(view.host.textContent).toContain("ok & <img>")
    expect(view.host.querySelector("img")).toBeNull()
    setLive(false)
    await waitFor(() => view.host.querySelector('[data-markdown-key$=":full"] strong'))
    expect(view.host.textContent).toContain("The result so far: ok & <img>")
    expect(view.host.querySelector("img")).toBeNull()
  } finally {
    view.dispose()
  }
})

import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const source = (path: string) => readFileSync(resolve(import.meta.dir, path), "utf8").replace(/\r\n/g, "\n")

const layout = source("../webview-ui/src/styles/chat-layout.css")
const messages = source("../webview-ui/src/v2/messages.tsx")
const sessionView = source("../webview-ui/src/v2/session-view.tsx")

const ruleBody = (selector: string) => {
  const start = layout.indexOf(selector)
  if (start === -1) return undefined
  return layout.slice(layout.indexOf("{", start) + 1, layout.indexOf("}", start))
}

// The question dock streams inline at the end of the transcript, as in v1, so
// it scrolls with the output. It shares the readable lane of the other inline
// rows rather than spanning the whole surface width on wide layouts.
test("question dock keeps the transcript readable lane", () => {
  const body = ruleBody('.chat-view .message-list-content > [data-component="question-dock"]')

  expect(body).toBeDefined()
  expect(body).toContain("max-width: var(--chat-readable-width)")
  expect(body).toContain("margin-inline: auto")
})

// A composer-lane rule would re-pin the dock under the transcript and undo the
// scroll behavior even though the component renders inline.
test("question dock has no composer-lane rule", () => {
  expect(ruleBody('.chat-view .chat-input > [data-component="question-dock"]')).toBeUndefined()
})

// The composer block, found by the indent of its own closing tag so the test does not depend on surrounding wrappers.
const composerBlock = () => {
  const lines = sessionView.split("\n")
  const start = lines.findIndex((line) => line.trim() === '<div class="chat-input">')
  if (start < 0) return undefined
  const indent = lines[start].match(/^\s*/)?.[0] ?? ""
  const end = lines.findIndex((line, index) => index > start && line === `${indent}</div>`)
  return end < 0 ? undefined : lines.slice(start + 1, end).join("\n")
}

// The transcript owns the dock, so it must not also be rendered above the
// prompt input, where it could not scroll with the conversation.
test("the question dock renders in the transcript only", () => {
  const composer = composerBlock()

  expect(composer).toBeDefined()
  expect(composer).not.toContain("QuestionDock")
  expect(sessionView).toContain("<Show when={props.readOnly ? undefined : forms()[0]} keyed>")
  expect(sessionView).toContain("<QuestionDock form={form}")
  expect(messages).toContain("{props.question}")
})

// The empty transcript layout centers its children in a row, so the dock would
// land beside the welcome screen without the readable lane.
test("a pending question keeps the transcript lane while the transcript is empty", () => {
  expect(sessionView).toMatch(/tail=\{[^\n]*!!forms\(\)\[0\]/)
  expect(messages).toContain("!props.tail?.()")
  expect(messages).toContain('"message-list-content-empty"')
})

// Keeping the transcript lane on an empty transcript costs the welcome screen
// the empty layout's centering, so it has to grow into the free space instead.
test("the welcome screen keeps centering inside the transcript lane", () => {
  expect(ruleBody(".message-list-content > .message-list-empty")).toContain("flex: 1")
})

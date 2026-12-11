import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const source = (path: string) => readFileSync(resolve(import.meta.dir, path), "utf8").replace(/\r\n/g, "\n")

const layout = source("../webview-ui/src/styles/chat-layout.css")
const banners = source("../webview-ui/src/styles/banners.css")
const dock = source("../webview-ui/src/styles/permission-dock.css")
const messages = source("../webview-ui/src/v2/messages.tsx")
const permission = source("../webview-ui/src/v2/permission.tsx")
const sessionView = source("../webview-ui/src/v2/session-view.tsx")

const ruleBody = (css: string, selector: string) => {
  // Without this, a selector that also appears in a comment resolves to the wrong rule body.
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "")
  const start = clean.indexOf(selector)
  if (start === -1) return undefined
  return clean.slice(clean.indexOf("{", start) + 1, clean.indexOf("}", start))
}

// The composer block, found by the indent of its own closing tag so the test does not depend on surrounding wrappers.
const composerBlock = () => {
  const lines = sessionView.split("\n")
  const start = lines.findIndex((line) => line.trim() === '<div class="chat-input">')
  if (start < 0) return undefined
  const indent = lines[start].match(/^\s*/)?.[0] ?? ""
  const end = lines.findIndex((line, index) => index > start && line === `${indent}</div>`)
  return end < 0 ? undefined : lines.slice(start + 1, end).join("\n")
}

// The slots render after the loaded-transcript gate, inside the scrollable content and before the prompt rail.
const gate = messages.indexOf("Outside the loaded-transcript gate")
const beforeRail = messages.indexOf("<PromptRail")
const inTranscriptTail = (slot: string) => {
  const at = messages.indexOf(slot)
  return at > gate && at < beforeRail
}

// Scrolling up through the conversation must move the card with it instead of pinning it above the prompt.
test("the permission card renders at the end of the transcript only", () => {
  const composer = composerBlock()

  expect(composer).toBeDefined()
  expect(composer).not.toContain("PermissionDock")
  expect(sessionView).toContain("<PermissionDock request={request} onPreview={props.onPreviewEdit} />")
  expect(inTranscriptTail("{props.permission}")).toBe(true)
})

// A pending ask on an empty transcript must keep the readable lane instead of joining the centered welcome row.
test("a permission or /btw slot keeps the transcript lane while the transcript is empty", () => {
  expect(messages).toContain("!props.tail?.()")
  expect(messages).toContain('"message-list-content-empty"')
  expect(sessionView).toContain("tail={() => !props.readOnly && (!!visiblePermission() || !!btw.state())}")
})

test("the permission card keeps the transcript readable lane", () => {
  const body = ruleBody(layout, '.chat-view .message-list-content > [data-component="permission-shortcuts"]')

  expect(body).toBeDefined()
  expect(body).toContain("max-width: var(--chat-readable-width)")
  expect(body).toContain("margin-inline: auto")
})

// A composer-lane rule would re-pin the card under the transcript and undo the scroll behavior.
test("the permission card has no composer-lane rule", () => {
  expect(layout).not.toContain('.chat-input > [data-component="permission-shortcuts"]')
  expect(layout).not.toContain('.chat-input:has(> [data-component="permission-shortcuts"])')
})

// Containing overscroll would stop a wheel over the card at the end of its body instead of scrolling the transcript.
test("scrolling over the card chains on to the transcript", () => {
  const body = ruleBody(dock, '[data-slot="permission-scroll"]')

  expect(body).toBeDefined()
  expect(body).toContain("overflow-y: auto")
  expect(body).not.toContain("overscroll-behavior")
})

// Only the shell action repeats itself as parsed resources; other command-bearing asks keep their resource list.
test("the permission card hides the repeated resource list for the shell action only", () => {
  expect(permission).toContain('!command() || props.request.action !== "shell"')
})

// The /btw answer is session content like the recap, so it scrolls with the transcript instead of sitting on the prompt.
test("the /btw answer renders at the end of the transcript only", () => {
  const composer = composerBlock()

  expect(composer).toBeDefined()
  expect(composer).not.toContain("BtwBanner")
  expect(sessionView).toContain("<BtwBanner btw={item()} onDismiss={btw.dismiss} />")
  expect(inTranscriptTail("{props.btw}")).toBe(true)
})

test("the /btw answer keeps the transcript readable lane and has no composer-lane rule", () => {
  const body = ruleBody(layout, '.chat-view .message-list-content > [data-component="v2-btw"]')

  expect(body).toBeDefined()
  expect(body).toContain("max-width: var(--chat-readable-width)")
  expect(layout).not.toContain(".chat-input > .session-btw-banner")
})

// A capped answer would scroll inside the banner, a second scroll area within the transcript.
test("a long /btw answer scrolls with the transcript", () => {
  const body = ruleBody(banners, ".session-btw-answer")

  expect(body).toBeDefined()
  expect(body).not.toContain("max-height")
  expect(body).not.toContain("overflow")
})

import { describe, expect, test } from "bun:test"
import { html } from "../src/chat"

const base = {
  csp: "vscode-webview:",
  script: "webview.js",
  style: "webview.css",
  icons: "icons",
  worker: "worker.js",
  markdown: "markdown.js",
  directory: "/tmp/project",
  size: 13,
  language: "en",
  version: "0.0.0",
  settings: {},
}

const surface = (view: "chat" | "chatTab" | "sessions" | "settings" | "profile" | "marketplace" | "agentManager") => {
  const match = html({ ...base, view }).match(/body \{ background-color: ([^;]+);/)
  if (!match) throw new Error(`no body background for ${view}`)
  return match[1]
}

const page = (view: "chat" | "chatTab" | "sessions" | "settings" | "profile" | "marketplace" | "agentManager") =>
  html({ ...base, view })

describe("webview script loading", () => {
  test("every webview panel loads an ES module", () => {
    expect(page("settings")).toContain('type="module"')
    expect(page("profile")).toContain('type="module"')
    expect(page("marketplace")).toContain('type="module"')
    expect(page("chat")).toContain('type="module"')
    expect(page("agentManager")).toContain('type="module"')
  })

  test("every webview panel allows its chunks with strict-dynamic", () => {
    expect(page("settings")).toContain("'strict-dynamic'")
    expect(page("profile")).toContain("'strict-dynamic'")
    expect(page("marketplace")).toContain("'strict-dynamic'")
    expect(page("chat")).toContain("'strict-dynamic'")
    expect(page("agentManager")).toContain("'strict-dynamic'")
  })
})

describe("webview body surface", () => {
  test("the sidebar, sessions view and Agent Manager share the sidebar background", () => {
    const sidebar = "var(--vscode-sideBar-background, var(--vscode-editor-background))"
    expect(surface("chat")).toBe(sidebar)
    expect(surface("sessions")).toBe(sidebar)
    expect(surface("agentManager")).toBe(sidebar)
  })

  test("the Chat tab, Settings, Profile and Marketplace panels keep the editor background", () => {
    expect(surface("chatTab")).toBe("var(--vscode-editor-background)")
    expect(surface("settings")).toBe("var(--vscode-editor-background)")
    expect(surface("profile")).toBe("var(--vscode-editor-background)")
    expect(surface("marketplace")).toBe("var(--vscode-editor-background)")
  })
})

describe("webview sidebar edge", () => {
  test("only the sidebar view carries the physical workbench edge", () => {
    expect(html({ ...base, view: "chat", sidebar: "left" })).toContain('data-sidebar="left"')
    expect(html({ ...base, view: "chat", sidebar: "right" })).toContain('data-sidebar="right"')
    expect(page("chat")).toContain('data-sidebar=""')
    expect(page("agentManager")).toContain('data-sidebar=""')
  })
})

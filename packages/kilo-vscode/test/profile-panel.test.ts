import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { createServer } from "node:http"
import * as vscode from "vscode"
import { wire } from "../src/chat"
import { profile } from "../src/profile-panel"
import type { ToHost, ToWebview } from "../src/protocol"
import type { Manager } from "../src/server"
import { transport } from "../webview-ui/src/v2/transport"

const window = vscode.window as unknown as Record<string, unknown>
const commands = vscode.commands as unknown as Record<string, unknown>
const original = {
  create: window.createWebviewPanel,
  serializer: window.registerWebviewPanelSerializer,
  execute: commands.executeCommand,
}

function fakePanel() {
  const disposers: Array<() => void> = []
  const receivers: Array<(message: ToHost) => void> = []
  const posted: ToWebview[] = []
  const visibilityListeners = new Set<(event: { webviewPanel: { visible: boolean } }) => void>()
  const panel = {
    reveals: 0,
    visible: true,
    setVisible(visible: boolean) {
      panel.visible = visible
      for (const listener of visibilityListeners) listener({ webviewPanel: panel })
    },
    onDidChangeViewState(listener: (event: { webviewPanel: { visible: boolean } }) => void) {
      visibilityListeners.add(listener)
      return { dispose: () => visibilityListeners.delete(listener) }
    },
    posted,
    receive: (message: ToHost) => receivers.forEach((callback) => callback(message)),
    iconPath: undefined as unknown,
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: (callback: (message: ToHost) => void) => {
        receivers.push(callback)
        return { dispose: () => undefined }
      },
      postMessage: async (message: ToWebview) => {
        posted.push(message)
        return true
      },
      asWebviewUri: (uri: unknown) => uri,
    },
    reveal: () => {
      panel.reveals++
    },
    onDidDispose: (callback: () => void) => {
      disposers.push(callback)
      return { dispose: () => undefined }
    },
    dispose: () => disposers.forEach((callback) => callback()),
  }
  return panel
}

const context = {
  extensionUri: vscode.Uri.file("/ext"),
  extensionPath: "/ext",
  globalStorageUri: vscode.Uri.file("/storage"),
  globalState: { get: (_key: string, fallback?: unknown) => fallback, update: async () => undefined },
  workspaceState: { get: () => undefined, update: async () => undefined },
  extension: { packageJSON: { version: "test" } },
} as unknown as vscode.ExtensionContext

describe("profile panel auto-login", () => {
  const state: {
    created: ReturnType<typeof fakePanel>[]
    executed: Array<{ command: string; args: unknown[] }>
  } = { created: [], executed: [] }

  beforeEach(() => {
    state.created = []
    state.executed = []
    window.createWebviewPanel = () => {
      const panel = fakePanel()
      state.created.push(panel)
      return panel
    }
    window.registerWebviewPanelSerializer = () => ({ dispose: () => undefined })
    commands.executeCommand = async (command: string, ...args: unknown[]) => {
      state.executed.push({ command, args })
      return undefined
    }
  })

  afterEach(() => {
    window.createWebviewPanel = original.create
    window.registerWebviewPanelSerializer = original.serializer
    commands.executeCommand = original.execute
  })

  const create = () => profile({ context, server: {} as Manager, directory: "/tmp/project" })

  it("releases the panel's exact reconnect when closed with its recovery GET in flight", async () => {
    const recovery = Promise.withResolvers<void>()
    const unblock = Promise.withResolvers<void>()
    const released = Promise.withResolvers<{ path: string; authorized: boolean }>()
    const connectPath = "/api/integration/kilo/connect/oauth"
    const attemptPath = `${connectPath}/con_owned?directory=%2Ftmp%2Fproject`
    const authorization = "Basic synthetic-panel-proof"
    let deletes = 0
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (request.method === "POST" && url.pathname === connectPath)
          return Response.json({ data: { attemptID: "con_owned" } })
        if (request.method === "GET") {
          recovery.resolve()
          await unblock.promise
          return Response.json({ data: { status: "confirm" } })
        }
        if (request.method !== "DELETE") return new Response(null, { status: 405 })
        if (++deletes === 1) return new Response(null, { status: 503 })
        released.resolve({ path: url.pathname + url.search, authorized: request.headers.get("authorization") === authorization })
        return new Response(null, { status: 204 })
      },
    })
    const manager = { get: async () => ({ url: server.url.origin, authorization }) } as Manager
    const owner = profile({ context, server: manager, directory: "/tmp/project" })
    owner.open()
    const panel = state.created[0]
    const web = transport(panel.receive)
    panel.webview.postMessage = async (message) => {
      queueMicrotask(() => web.receive(message))
      return true
    }
    const abort = new AbortController()
    try {
      const origin = "http://kilo.invalid"
      const attempt = origin + attemptPath
      const connected = await web.fetch(`${origin}${connectPath}?directory=%2Ftmp%2Fproject`, {
        method: "POST",
        body: JSON.stringify({ methodID: "device", reconnect: true }),
      })
      expect(await connected.json()).toEqual({ data: { attemptID: "con_owned" } })
      expect((await web.fetch(attempt, { method: "DELETE" })).status).toBe(503)
      const checking = web.fetch(attempt, { signal: abort.signal }).catch(() => undefined)
      const deadline = Promise.withResolvers<never>()
      AbortSignal.timeout(3_000).addEventListener("abort", () => deadline.reject(new Error("Panel close did not release its attempt")), { once: true })
      await Promise.race([recovery.promise, deadline.promise])
      panel.dispose()
      expect(await Promise.race([released.promise, deadline.promise])).toEqual({ path: attemptPath, authorized: true })
      abort.abort()
      await checking
    } finally {
      unblock.resolve()
      abort.abort()
      panel.dispose()
      owner.dispose()
    }
  })

  it("releases a reconnect decoded after close without reviving other panel requests", async () => {
    const prefix = "/api/integration/kilo/connect/oauth"
    const query = "?directory=%2Ftmp%2Fproject"
    const authorization = "Basic synthetic-panel-proof"
    const connect = Promise.withResolvers<void>()
    const generic = Promise.withResolvers<void>()
    const genericClosed = Promise.withResolvers<void>()
    const finishBody = Promise.withResolvers<void>()
    const released = Promise.withResolvers<{ path: string | undefined; authorized: boolean }>()
    const server = createServer((request, response) => {
      if (request.method === "POST" && request.url === `${prefix}${query}`) {
        request.resume()
        response.writeHead(200, { "content-type": "application/json" })
        response.write('{"data":{"attemptID":"')
        connect.resolve()
        void finishBody.promise.then(() => response.end('con_late"}}'))
      } else if (request.url === "/api/info") {
        response.once("close", () => genericClosed.resolve())
        generic.resolve()
      } else if (request.method === "DELETE") {
        released.resolve({ path: request.url, authorized: request.headers.authorization === authorization })
        response.writeHead(204).end()
      } else {
        response.writeHead(404).end()
      }
    })
    const listening = Promise.withResolvers<void>()
    server.listen(0, "127.0.0.1", () => listening.resolve())
    await listening.promise
    const address = server.address()
    if (typeof address !== "object" || !address) throw new Error("Fixture did not bind a loopback port")
    const manager = { get: async () => ({ url: `http://127.0.0.1:${address.port}`, authorization }) } as Manager
    const owner = profile({ context, server: manager, directory: "/tmp/project" })
    owner.open()
    const panel = state.created[0]
    const deadline = Promise.withResolvers<never>()
    AbortSignal.timeout(3_000).addEventListener(
      "abort",
      () => deadline.reject(new Error("Expected host to release late exact attempt")),
      { once: true },
    )
    try {
      panel.receive({
        type: "fetch",
        id: 1,
        method: "POST",
        headers: [],
        path: `${prefix}${query}`,
        body: JSON.stringify({ methodID: "device", reconnect: true }),
      })
      panel.receive({ type: "fetch", id: 2, method: "GET", headers: [], path: "/api/info" })
      await Promise.race([Promise.all([connect.promise, generic.promise]), deadline.promise])
      panel.dispose()
      await Promise.race([genericClosed.promise, deadline.promise])
      finishBody.resolve()
      expect(await Promise.race([released.promise, deadline.promise])).toEqual({ path: `${prefix}/con_late${query}`, authorized: true })
      expect(panel.posted.filter((message) => "id" in message && (message.id === 1 || message.id === 2))).toEqual([])
    } finally {
      finishBody.resolve()
      panel.dispose()
      owner.dispose()
      server.closeAllConnections()
      server.close()
    }
  })

  it("opens fresh panel with login: true and starts login once profileReady arrives", () => {
    const panel = create()
    panel.open({ login: true })
    expect(state.created).toHaveLength(1)
    expect(state.created[0]!.posted.filter((msg) => msg.type === "profileLogin")).toEqual([])

    state.created[0]!.receive({ type: "profileReady" })
    expect(state.created[0]!.posted.filter((msg) => msg.type === "profileLogin")).toEqual([{ type: "profileLogin" }])

    // A subsequent ready handshake does not replay the consumed login request.
    state.created[0]!.receive({ type: "profileReady" })
    expect(state.created[0]!.posted.filter((msg) => msg.type === "profileLogin")).toHaveLength(1)
    panel.dispose()
  })

  it("opens fresh panel without login: true and does not auto-start login", () => {
    const panel = create()
    panel.open()
    state.created[0]!.receive({ type: "profileReady" })
    expect(state.created[0]!.posted.filter((msg) => msg.type === "profileLogin")).toEqual([])
    panel.dispose()
  })

  it("delivers current visibility on ready and later changes only while attached", () => {
    const controller = create()
    controller.open()
    const panel = state.created[0]
    if (!panel) throw new Error("Profile panel did not open")
    const visibility = () => panel.posted.filter((message) => message.type === "profileVisibility")
    panel.setVisible(false)
    expect(visibility()).toEqual([])
    panel.receive({ type: "profileReady" })
    panel.setVisible(true)
    panel.setVisible(false)
    panel.dispose()
    panel.setVisible(true)
    expect(visibility()).toEqual([
      { type: "profileVisibility", visible: false },
      { type: "profileVisibility", visible: true },
      { type: "profileVisibility", visible: false },
    ])
    controller.dispose()
  })

  it("reveals an already-open ready panel with login: true and starts login immediately", () => {
    const panel = create()
    panel.open()
    state.created[0]!.receive({ type: "profileReady" })
    expect(state.created[0]!.posted.filter((msg) => msg.type === "profileLogin")).toEqual([])

    panel.open({ login: true })
    expect(state.created).toHaveLength(1)
    expect(state.created[0]!.reveals).toBe(1)
    expect(state.created[0]!.posted.filter((msg) => msg.type === "profileLogin")).toEqual([{ type: "profileLogin" }])
    panel.dispose()
  })

  it("queues login when an already-open panel is revealed before profileReady", () => {
    const panel = create()
    panel.open()
    panel.open({ login: true })
    expect(state.created[0]!.reveals).toBe(1)
    expect(state.created[0]!.posted.filter((msg) => msg.type === "profileLogin")).toEqual([])

    state.created[0]!.receive({ type: "profileReady" })
    expect(state.created[0]!.posted.filter((msg) => msg.type === "profileLogin")).toEqual([{ type: "profileLogin" }])
    panel.dispose()
  })

  it("persists a confirmed workspace organization from the webview message", async () => {
    const updates: [string, unknown][] = []
    const recording = {
      ...context,
      workspaceState: {
        get: () => undefined,
        update: async (key: string, value: unknown) => {
          updates.push([key, value])
        },
      },
    } as unknown as vscode.ExtensionContext
    const panel = profile({ context: recording, server: {} as Manager, directory: "/tmp/project" })
    panel.open()
    const org = "11111111-2222-3333-4444-555555555555"
    state.created[0]!.receive({ type: "persistWorkspaceOrganization", organizationID: org, organizationName: "Acme" })
    await Promise.resolve()
    // The combined selection is the first, synchronous write of the handler.
    const saved = () => updates.filter(([key]) => key === "kilo.v2.workspaceOrganization").map(([, value]) => value)
    expect(saved()).toEqual([{ id: org, name: "Acme" }])
    state.created[0]!.receive({ type: "persistWorkspaceOrganization", organizationID: null })
    await Promise.resolve()
    expect(saved()).toEqual([{ id: org, name: "Acme" }, { id: "personal" }])
    // A malformed organization from the webview is refused before any write.
    state.created[0]!.receive({ type: "persistWorkspaceOrganization", organizationID: "team-name" })
    await Promise.resolve()
    expect(saved()).toEqual([{ id: org, name: "Acme" }, { id: "personal" }])
    panel.dispose()
  })

  it("routes openProfile with and without login: true from both Sidebar and Agent Manager webviews", () => {
    for (const view of ["chat", "agentManager"] as const) {
      const panel = fakePanel()
      const surface = wire({
        context,
        server: {} as Manager,
        directory: "/tmp/project",
        webview: panel.webview as unknown as vscode.Webview,
        view,
      })
      state.executed = []
      panel.receive({ type: "openProfile" })
      panel.receive({ type: "openProfile", login: true })
      expect(state.executed).toEqual([
        { command: "kilo-code.v2.profile", args: [undefined] },
        { command: "kilo-code.v2.profile", args: [{ login: true }] },
      ])
      surface.dispose()
    }
  })
})

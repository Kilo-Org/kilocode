import { readFile, readdir } from "node:fs/promises"
import path from "node:path"
import { OpenCode, type OpenCodeClient, type OpenCodeEvent } from "@opencode/client"
import { headers } from "@opencode/client/service"
import { Schema } from "effect"
import { local } from "./local"
import type { Target } from "./relay"
import { canonicalPath } from "./settings-paths"

const registration = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ url: Schema.String, password: Schema.String, pid: Schema.Number, version: Schema.String }),
  ),
)
const activeResponse = Schema.decodeUnknownSync(
  Schema.Struct({ data: Schema.Record(Schema.String, Schema.Struct({ type: Schema.Literal("running") })) }),
)
const timeout = () => AbortSignal.timeout(2_000)

/** Read only registrations for this profile. Never start, stop, or replace the managed service from a window. */
async function discover(state: string, version: string) {
  const names = await readdir(state).catch(() => [])
  for (const name of names.filter((name) => /^service(?:-[\w-]+)?\.json$/.test(name))) {
    const value = registration(await readFile(path.join(state, name), "utf8").catch(() => undefined))
    if (value._tag === "None" || value.value.version !== version) continue
    const info = value.value
    const url = URL.canParse(info.url) ? new URL(info.url) : undefined
    if (!url || url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname)) continue
    const auth = headers({ url: url.origin, auth: { type: "basic", username: "opencode", password: info.password } })
    if (!auth) continue
    const api = OpenCode.make({ baseUrl: url.origin, headers: auth, fetch: local })
    const health = await api.server.info({ signal: timeout() }).catch(() => undefined)
    if (health?.pid === info.pid && health.version === version)
      return { api, target: { url: url.origin, authorization: auth.authorization } }
  }
}

const sessionPath = /^\/api\/(?:experimental\/)?session\/(ses_[\w-]+)(?:\/|$)/

/** Attach the sidebar to drains that were already running in the managed service when the window connected. */
export function managedSessions(input: {
  state: string
  directory: string
  postEvent: (event: OpenCodeEvent) => void
  postSessions: (ids: string[]) => void
}) {
  const lifetime = new AbortController()
  const owned = new Set<string>()
  const running = new Set<string>()
  let connecting: Promise<Target | undefined> | undefined

  async function connect(window: Target) {
    const api = OpenCode.make({ baseUrl: window.url, headers: { authorization: window.authorization }, fetch: local })
    const current = await api.server.info({ signal: timeout() })
    const found = await discover(input.state, current.version)
    if (!found || lifetime.signal.aborted) return
    const directory = await canonicalPath(input.directory)
    const controller = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, controller.signal])
    const stream = found.api.event.subscribe({ signal })[Symbol.asyncIterator]()
    const deadline = setTimeout(() => controller.abort(), 2_000)
    const first = await stream.next().finally(() => clearTimeout(deadline))
    if (first.done || first.value.type !== "server.connected") {
      controller.abort()
      return
    }
    const snapshot = await scopedActive(found.api, directory).catch(() => undefined)
    if (!snapshot?.length || signal.aborted) {
      controller.abort()
      return
    }
    for (const id of snapshot) {
      owned.add(id)
      running.add(id)
    }
    input.postSessions([...owned])
    void follow(stream)
      .catch(() => undefined)
      .finally(() => controller.abort())
    return found.target
  }

  async function follow(stream: AsyncIterator<OpenCodeEvent>) {
    // The HTTP reply can outlive the webview. Disposing the subscription never stops the managed service.
    for (let next = await stream.next(); !next.done; next = await stream.next()) {
      const event = next.value
      if (!("sessionID" in event.data) || typeof event.data.sessionID !== "string" || !owned.has(event.data.sessionID))
        continue
      if (event.type === "session.execution.started") running.add(event.data.sessionID)
      if (
        event.type === "session.execution.succeeded" ||
        event.type === "session.execution.failed" ||
        event.type === "session.execution.interrupted"
      )
        running.delete(event.data.sessionID)
      input.postEvent(event)
    }
  }

  return {
    async target(window: Target, url: URL) {
      const session = sessionPath.exec(url.pathname)?.[1]
      if (url.pathname !== "/api/event" && url.pathname !== "/api/session/active" && !session) return window
      connecting ??= connect(window).catch(() => undefined)
      // The webview's primary event stream must not wait for a second server to answer.
      if (url.pathname === "/api/event") return window
      const target = await connecting
      return target && session && owned.has(session) ? target : window
    },
    async response(url: URL, response: Response) {
      if (!response.ok || url.pathname !== "/api/session/active" || running.size === 0) return response
      const body = activeResponse(await response.json())
      const data = { ...body.data }
      for (const id of running) data[id] = { type: "running" }
      return Response.json({ data })
    },
    dispose: () => lifetime.abort(),
  }
}

async function scopedActive(api: OpenCodeClient, directory: string) {
  const active = await api.session.active({ signal: timeout() })
  const sessions = await Promise.all(
    Object.keys(active).map((sessionID) =>
      api.session.get({ sessionID }, { signal: timeout() }).catch(() => undefined),
    ),
  )
  return sessions.flatMap((session) => (session?.location.directory === directory ? [session.id] : []))
}

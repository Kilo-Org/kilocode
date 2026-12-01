import { readFile, readdir } from "node:fs/promises"
import path from "node:path"
import { OpenCode, type OpenCodeClient, type OpenCodeEvent } from "@opencode/client"
import { headers } from "@opencode/client/service"
import { Schema } from "effect"
import { local } from "./local"
import type { Target } from "./relay"
import { canonicalPath } from "./settings-paths"
import { directoryKey } from "./shared/directory-key"

const registration = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ url: Schema.String, password: Schema.String, pid: Schema.Number, version: Schema.String }),
  ),
)
const activeResponse = Schema.decodeUnknownSync(
  Schema.Struct({ data: Schema.Record(Schema.String, Schema.Struct({ type: Schema.Literal("running") })) }),
)
const TIMEOUT = 2_000
const RETRY = 1_000
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"])
const timeout = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)])

/** Read only registrations for this profile. Never start, stop, or replace the managed service from a window. */
async function discover(file: string, version: string, signal: AbortSignal) {
  const value = registration(await readFile(file, { encoding: "utf8", signal }).catch(() => undefined))
  if (value._tag === "None" || value.value.version !== version || signal.aborted) return
  const info = value.value
  const url = URL.canParse(info.url) ? new URL(info.url) : undefined
  if (!url || url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) return
  const auth = headers({ url: url.origin, auth: { type: "basic", username: "opencode", password: info.password } })
  if (!auth) return
  const api = OpenCode.make({ baseUrl: url.origin, headers: auth, fetch: local })
  const health = await api.server.info({ signal: timeout(signal) }).catch(() => undefined)
  if (health?.pid === info.pid && health.version === version)
    return { api, target: { url: url.origin, authorization: auth.authorization } }
}

const sessionPath = /^\/api\/(?:experimental\/)?session\/(ses_[\w-]+)(?:\/|$)/

export type ManagedSessionState = { ids: string[]; running: string[]; connected: boolean }

/** Attach the sidebar to drains that were already running in the managed service when the window connected. */
export function managedSessions(input: {
  state: string
  directory: string
  postEvent: (event: OpenCodeEvent) => void
  postSessions: (state: ManagedSessionState) => void
  retry?: number
}) {
  const lifetime = new AbortController()
  const owned = new Set<string>()
  const running = new Set<string>()
  let window: Target | undefined
  let target: Target | undefined
  let registrationFile: string | undefined
  let connecting: Promise<void> | undefined
  let retryAfter = 0
  let retry: ReturnType<typeof setTimeout> | undefined

  function scheduleRetry() {
    if (lifetime.signal.aborted) return
    const delay = input.retry ?? RETRY
    retryAfter = Date.now() + delay
    // Before attachment, retry only on relevant requests. Once attached, recover even when the sidebar is idle.
    if (!registrationFile || retry) return
    retry = setTimeout(() => {
      retry = undefined
      retryAfter = 0
      start()
    }, delay)
    retry.unref()
  }

  function start() {
    if (connecting) return connecting
    if (!window || target || lifetime.signal.aborted || Date.now() < retryAfter) return
    connecting = connect(window)
      .catch(() => undefined)
      .finally(() => {
        connecting = undefined
        if (!target) scheduleRetry()
      })
    return connecting
  }

  async function connect(window: Target) {
    const api = OpenCode.make({ baseUrl: window.url, headers: { authorization: window.authorization }, fetch: local })
    const current = await api.server.info({ signal: timeout(lifetime.signal) })
    const directory = directoryKey(await canonicalPath(input.directory))
    // On reconnect, reread the owning registration rather than handing pinned sessions to a different service.
    const files = registrationFile ? [registrationFile] : await registrations(input.state)
    for (const file of files) {
      const found = await discover(file, current.version, lifetime.signal)
      if (!found) continue
      const opened = await subscribe(found.api, directory, lifetime.signal, registrationFile === file)
      if (!opened) continue
      registrationFile = file
      target = found.target
      for (const id of opened.active) {
        owned.add(id)
        running.add(id)
      }
      postSessions(true)
      void follow(opened.stream, opened.signal)
        .catch(() => undefined)
        .finally(() => {
          opened.close()
          target = undefined
          running.clear()
          if (lifetime.signal.aborted) return
          postSessions(false)
          scheduleRetry()
        })
      return
    }
  }

  function postSessions(connected: boolean) {
    input.postSessions({ ids: [...owned], running: [...running], connected })
  }

  async function follow(stream: AsyncIterator<OpenCodeEvent>, signal: AbortSignal) {
    for (let next = await stream.next(); !next.done && !signal.aborted; next = await stream.next()) {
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
    async target(server: Target, url: URL) {
      const session = sessionPath.exec(url.pathname)?.[1]
      if (url.pathname !== "/api/event" && url.pathname !== "/api/session/active" && !session) return server
      window = server
      const pending = start()
      // The webview's primary event stream must not wait for a second server to answer.
      if (url.pathname === "/api/event") return server
      await pending
      if (!session || !owned.has(session)) return server
      // Falling back for a pinned session can start a second drain while its owner is only briefly disconnected.
      if (!target) throw new Error("Managed Kilo service is reconnecting")
      return target
    },
    async response(url: URL, response: Response) {
      if (!response.ok || url.pathname !== "/api/session/active" || running.size === 0) return response
      const body = activeResponse(await response.json())
      const data = { ...body.data }
      for (const id of running) data[id] = { type: "running" }
      return Response.json({ data })
    },
    dispose() {
      clearTimeout(retry)
      lifetime.abort()
    },
  }
}

async function registrations(state: string) {
  const names = await readdir(state).catch(() => [])
  return names
    .sort()
    .filter((name) => /^service(?:-[\w-]+)?\.json$/.test(name))
    .map((name) => path.join(state, name))
}

async function subscribe(api: OpenCodeClient, directory: string, lifetime: AbortSignal, reconnecting: boolean) {
  const controller = new AbortController()
  const signal = AbortSignal.any([lifetime, controller.signal])
  const stream = api.event.subscribe({ signal })[Symbol.asyncIterator]()
  const deadline = setTimeout(() => controller.abort(), TIMEOUT)
  const first = await stream
    .next()
    .catch(() => undefined)
    .finally(() => clearTimeout(deadline))
  // Subscribe before the active read so execution changes during the read are buffered by the stream.
  const active =
    first?.value?.type === "server.connected"
      ? await scopedActive(api, directory, signal).catch(() => undefined)
      : undefined
  if (!active || (!active.length && !reconnecting) || signal.aborted) {
    controller.abort()
    return
  }
  return { stream, active, signal, close: () => controller.abort() }
}

async function scopedActive(api: OpenCodeClient, directory: string, signal: AbortSignal) {
  const active = await api.session.active({ signal: timeout(signal) })
  const sessions = await Promise.all(
    Object.keys(active).map(async (sessionID) => {
      const session = await api.session.get({ sessionID }, { signal: timeout(signal) }).catch(() => undefined)
      if (session && directoryKey(await canonicalPath(session.location.directory)) === directory) return session.id
    }),
  )
  return sessions.filter((id) => id !== undefined)
}

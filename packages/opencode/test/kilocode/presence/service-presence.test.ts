import { expect, setSystemTime, spyOn, test } from "bun:test"
import { Effect } from "effect"
import { GlobalBus } from "@/bus/global"
import type { PresenceSession } from "@/kilocode/account/serve"
import { KiloViewers } from "@/kilocode/presence/service"
import { KiloSessions } from "@/kilo-sessions/kilo-sessions"

const active = {
  viewer: { id: "11111111-1111-4111-8111-111111111111", active: true },
  attached: ["ses_a"],
  visible: ["ses_a"],
}

function run(body: (viewers: KiloViewers.Interface) => Effect.Effect<void>, presenceSession: () => PresenceSession | undefined) {
  return Effect.gen(function* () {
    yield* body(yield* KiloViewers.Service)
  }).pipe(Effect.provide(KiloViewers.layerWithAccount({ presenceSession })), Effect.runPromise)
}

async function withEnv(env: Record<string, string | undefined>, body: () => Promise<void>) {
  const prior = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  const apply = (settings: typeof env) => {
    for (const [key, value] of Object.entries(settings)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  apply(env)
  try {
    await body()
  } finally {
    apply(prior)
  }
}

function receiver(answer: () => Response | Promise<Response>) {
  const subscribed = Promise.withResolvers<unknown>()
  const closed = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      if (req.method === "POST" && new URL(req.url).pathname === "/connect-ticket") return answer()
      if (server.upgrade(req, { headers: { "Sec-WebSocket-Protocol": "kilo.events.v1" } })) return
      return new Response(null, { status: 400 })
    },
    websocket: {
      message(_ws, message) { subscribed.resolve(JSON.parse(String(message))) },
      close() { closed.resolve() },
    },
  })
  return { server, subscribed: subscribed.promise, closed: closed.promise }
}

function eventEnv(url: URL) {
  return {
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_EVENT_SERVICE_URL: url.origin,
    KILO_PLATFORM: "cli",
    KILO_DISABLE_PRESENCE: undefined,
  }
}

test("disabled, unsupported, invalid, and inactive snapshots do no account work", async () => {
  const attachment = spyOn(KiloSessions, "setAttachedSessions")
  let accountReads = 0
  const account = () => { accountReads++; return undefined }
  const env = eventEnv(new URL("http://127.0.0.1:1"))
  try {
    await withEnv({ ...env, KILO_DISABLE_PRESENCE: "1" }, () => run((v) => v.update(active), account))
    await withEnv({ ...env, KILO_PLATFORM: "unsupported" }, () => run((v) => v.update(active), account))
    await withEnv(env, () => run((v) => Effect.gen(function* () {
      yield* v.update({ ...active, viewer: { ...active.viewer, id: "invalid" } })
      yield* v.update({ ...active, viewer: { ...active.viewer, active: false } })
    }), account))
    expect(accountReads).toBe(0)
    expect(attachment.mock.calls).toEqual([[["ses_a"]], [[]], [["ses_a"]], [[]], [["ses_a"]], [[]]])
  } finally {
    attachment.mockRestore()
  }
})

test("real ticket handshake retries temporary failures, but latches refusal until the account changes", async () => {
  let requests = 0
  const { server, subscribed, closed } = receiver(() => {
    requests++
    if (requests === 1) return new Response(null, { status: 503 })
    if (requests === 2) return new Response(null, { status: 403 })
    return Response.json({ ticket: "fixture-ticket" })
  })
  const warning = Promise.withResolvers<string>()
  const listen = (event: { payload?: { type?: string; properties?: { message?: string } } }) => {
    if (event.payload?.type === "tui.toast.show" && event.payload.properties?.message)
      warning.resolve(event.payload.properties.message)
  }
  GlobalBus.on("event", listen)
  try {
    let handshakes = 0
    const makeSession = (): PresenceSession => ({
      signal: new AbortController().signal,
      isCurrent: () => true,
      requestTicket(base, signal) {
        handshakes++
        return fetch(base + "/connect-ticket", { method: "POST", signal })
      },
    })
    let session = makeSession()
    await withEnv(eventEnv(server.url), () => run((v) => Effect.gen(function* () {
      yield* v.update(active)
      expect(yield* Effect.promise(() => warning.promise)).toContain("kilo account logout")
      expect(requests).toBe(2)
      setSystemTime(Date.now() + 65_000)
      yield* v.update(active)
      yield* v.invalidateAuth()
      yield* Effect.yieldNow
      expect(handshakes).toBe(2)
      session = makeSession()
      yield* v.update(active)
      expect(yield* Effect.promise(() => subscribed)).toEqual({
        type: "context.subscribe", contexts: ["/presence/cli", "/presence/cli-session/ses_a"],
      })
      expect(requests).toBe(3)
    }), () => session))
    await closed
  } finally {
    setSystemTime()
    GlobalBus.off("event", listen)
    await server.stop(true)
  }
})

test("retiring a generation during a ticket request ignores its late response", async () => {
  const pending = Promise.withResolvers<Response>()
  const entered = Promise.withResolvers<void>()
  const { server, subscribed } = receiver(() => Response.json({ ticket: "fixture-ticket" }))
  const cancel = new AbortController()
  let session: PresenceSession = {
    signal: cancel.signal,
    isCurrent: () => !cancel.signal.aborted,
    requestTicket: () => { entered.resolve(); return pending.promise },
  }
  try {
    await withEnv(eventEnv(server.url), () => run((v) => Effect.gen(function* () {
      yield* v.update(active)
      yield* Effect.promise(() => entered.promise)
      cancel.abort()
      session = {
        signal: new AbortController().signal,
        isCurrent: () => true,
        requestTicket: (base, signal) => fetch(base + "/connect-ticket", { method: "POST", signal }),
      }
      pending.resolve(new Response(null, { status: 401 }))
      yield* v.update(active)
      expect(yield* Effect.promise(() => subscribed)).toMatchObject({ type: "context.subscribe" })
      expect(server.pendingWebSockets).toBe(1)
    }), () => session))
  } finally {
    pending.resolve(new Response(null, { status: 503 }))
    await server.stop(true)
  }
})

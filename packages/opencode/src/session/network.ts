// kilocode_change - new file
import { Context, Effect, Layer, Schema, Types } from "effect"
import { connect } from "node:net"
import { Bus } from "../bus"
import { BusEvent } from "../bus/bus-event"
import { QuestionID } from "../question/schema"
import { SessionID } from "../session/schema"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { InstanceState } from "@/effect/instance-state"
import { InstanceRef } from "@/effect/instance-ref"
import { capture } from "@/kilocode/instance"
import type { InstanceContext } from "@/project/instance-context"
import { makeRuntime } from "@/effect/run-service"
import * as Log from "@opencode-ai/core/util/log"
import { fn } from "@/kilocode/fn"
import { MCP } from "../mcp"
import { zod } from "@opencode-ai/core/effect-zod"
import { withStatics } from "@opencode-ai/core/schema"
import z from "zod"

export namespace SessionNetwork {
  const log = Log.create({ service: "session.network" })
  const codes = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ETIMEDOUT",
    "ENETUNREACH",
    "EHOSTUNREACH",
    "ENETDOWN",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_SOCKET",
    "ERR_SOCKET_CONNECTION_TIMEOUT",
  ])
  const urls = ["https://kilo.ai", "https://example.com", "https://cloudflare.com/cdn-cgi/trace"]
  const POLL_MS = 3_000
  const PROBE_MS = 5_000
  const RESUME_MS = 10_000

  function chain(err: unknown, seen = new Set<unknown>()): unknown[] {
    if (err === undefined) return []
    if (typeof err === "object" && err !== null) {
      if (seen.has(err)) return []
      seen.add(err)
    }
    const cause = typeof err === "object" && err !== null ? (err as { cause?: unknown }).cause : undefined
    const kids =
      typeof err === "object" && err !== null && Array.isArray((err as { errors?: unknown }).errors)
        ? ((err as { errors: unknown[] }).errors ?? [])
        : []
    return [err, ...chain(cause, seen), ...kids.flatMap((item) => chain(item, seen))]
  }

  function msgs(err: unknown) {
    return chain(err).flatMap((item) => {
      const msg =
        item instanceof Error
          ? item.message
          : typeof item === "string"
            ? item
            : typeof item === "object" && item !== null && typeof (item as { message?: unknown }).message === "string"
              ? (item as { message: string }).message
              : undefined
      return msg ? [msg] : []
    })
  }

  export const Wait = Schema.Struct({
    id: QuestionID,
    sessionID: SessionID,
    message: Schema.String,
    restored: Schema.Boolean,
    time: Schema.Struct({
      created: Schema.Finite,
      restored: Schema.optional(Schema.Finite),
    }),
  })
    .annotate({ identifier: "SessionNetworkWait" })
    .pipe(withStatics((s) => ({ zod: zod(s) })))
  export type Wait = Schema.Schema.Type<typeof Wait>

  export const Event = {
    Asked: BusEvent.define("session.network.asked", Wait),
    Replied: BusEvent.define(
      "session.network.replied",
      Schema.Struct({
        sessionID: SessionID,
        requestID: QuestionID,
      }),
    ),
    Rejected: BusEvent.define(
      "session.network.rejected",
      Schema.Struct({
        sessionID: SessionID,
        requestID: QuestionID,
      }),
    ),
    Restored: BusEvent.define(
      "session.network.restored",
      Schema.Struct({
        sessionID: SessionID,
        requestID: QuestionID,
        time: Schema.Finite,
      }),
    ),
  }

  interface StateShape {
    context: InstanceContext
    pending: Map<
      QuestionID,
      {
        info: Types.Mutable<Wait>
        abort: AbortSignal
        resolve: () => void
        reject: (e: unknown) => void
      }
    >
  }

  class StateService extends Context.Service<StateService, { readonly get: () => Effect.Effect<StateShape> }>()(
    "@kilocode/SessionNetwork.State",
  ) {}

  const stateLayer = Layer.effect(
    StateService,
    Effect.gen(function* () {
      const is = yield* InstanceState.make(
        Effect.fn("SessionNetwork.state")(function* (ctx) {
          return { context: ctx, pending: new Map() } as StateShape
        }),
      )
      return StateService.of({
        get: () => InstanceState.get(is),
      })
    }),
  )

  const stateRuntime = makeRuntime(StateService, stateLayer)
  const state = (): Promise<StateShape> => {
    const ctx = capture()
    if (!ctx) return Promise.reject(new Error("Instance context not available"))
    return stateRuntime.runPromise((svc) => svc.get().pipe(Effect.provideService(InstanceRef, ctx)))
  }

  export function code(err: unknown) {
    for (const item of chain(err)) {
      const code = (item as { code?: unknown })?.code
      if (typeof code === "string") return code
    }
  }

  export function disconnected(err: unknown) {
    for (const item of chain(err)) {
      const match = (item as { code?: unknown })?.code
      if (typeof match === "string" && codes.has(match)) return true
    }
    // kilocode_change - recognize AbortSignal.timeout() errors
    for (const item of chain(err)) {
      if (item instanceof DOMException && item.name === "TimeoutError") return true
    }
    return msgs(err).some((item) => {
      const msg = item.toLowerCase()
      if (msg.includes("load failed")) return true
      if (msg.includes("failed to fetch")) return true
      if (msg.includes("fetch failed")) return true
      if (msg.includes("network connection was lost")) return true
      if (msg.includes("network is unreachable")) return true
      if (msg.includes("socket connection")) return true
      if (msg.includes("socket hang up")) return true
      if (msg.includes("connection timed out")) return true
      if (msg.includes("connection terminated")) return true
      if (msg.includes("connect timeout")) return true
      if (msg.includes("unable to connect") && msg.includes("access the url")) return true
      return false
    })
  }

  /** Message for a server-side connection reset; shared with serverReset so routing cannot drift from the wording. */
  const resetMessage = "Connection reset by server"

  export function message(err: unknown) {
    // kilocode_change - check for timeout first
    for (const item of chain(err)) {
      if (item instanceof DOMException && item.name === "TimeoutError") return "Request timed out"
    }
    const match = code(err)
    if (match === "ECONNRESET") return resetMessage
    if (match === "ECONNREFUSED") return "Connection refused"
    if (match === "ENOTFOUND") return "Host not found"
    if (match === "EAI_AGAIN") return "DNS lookup failed"
    if (match === "ETIMEDOUT") return "Connection timed out"
    if (match === "ENETUNREACH") return "Network is unreachable"
    if (match === "EHOSTUNREACH") return "Host is unreachable"
    if (match === "ENETDOWN") return "Network is down"
    if (match === "UND_ERR_CONNECT_TIMEOUT") return "Connection timed out"
    if (match === "UND_ERR_HEADERS_TIMEOUT") return "Request timed out"
    if (match === "UND_ERR_SOCKET") return "Network socket failed"
    if (match === "ERR_SOCKET_CONNECTION_TIMEOUT") return "Connection timed out"
    const matchMsg = msgs(err).find((item) => {
      const msg = item.toLowerCase()
      return msg.includes("unable to connect") && msg.includes("access the url")
    })
    if (matchMsg) return matchMsg
    if (msgs(err).some((item) => item.toLowerCase().includes("failed to fetch"))) return "Network request failed"
    if (msgs(err).some((item) => item.toLowerCase().includes("fetch failed"))) return "Network request failed"
    return "Network connection failed"
  }

  /**
   * A connection reset the error parser already marked retryable is a transient
   * server-side failure, not a dead local network: it belongs on the normal
   * retry path (backoff plus the retry limit) rather than the offline
   * reconnection wait.
   *
   * metadata.code is the durable signal, but fromError records only the
   * top-level code — a reset nested in a cause chain is caught by the message.
   */
  export function serverReset(err: unknown) {
    if (!SessionV1.APIError.isInstance(err)) return false
    if (!err.data.isRetryable) return false
    return err.data.metadata?.code === "ECONNRESET" || err.data.message === resetMessage
  }

  async function check(url: string) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), PROBE_MS)
    return fetch(url, {
      method: "HEAD",
      signal: ctl.signal,
    })
      .then((res) => res.status < 500)
      .catch(() => false)
      .finally(() => clearTimeout(timer))
  }

  export async function probe() {
    return Promise.any(
      urls.map(async (url) => {
        if (await check(url)) return true
        throw new Error("network probe failed")
      }),
    ).catch(() => false)
  }

  function host(url: string) {
    const target = URL.parse(url)
    if (!target) return
    return target.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase()
  }

  function ipv4(name: string) {
    const parts = name.split(".")
    if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) return
    const octet = parts.map(Number)
    if (octet.some((part) => part > 255)) return
    return octet
  }

  function mapped(name: string) {
    if (!name.startsWith("::ffff:")) return
    const rest = name.slice("::ffff:".length)
    if (rest.includes(".")) return rest
    const part = rest.split(":")
    if (part.length !== 2) return
    const hi = Number.parseInt(part[0] ?? "", 16)
    const lo = Number.parseInt(part[1] ?? "", 16)
    if (!Number.isInteger(hi) || !Number.isInteger(lo) || hi < 0 || lo < 0 || hi > 0xffff || lo > 0xffff) return
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  }

  export function local(url: string) {
    const name = host(url)
    if (!name) return false
    if (name === "localhost" || name.endsWith(".localhost")) return true
    if (name.endsWith(".local") || name.endsWith(".internal")) return true
    if (name === "::1" || name === "::" || name === "0.0.0.0") return true
    if (!name.includes(".") && !name.includes(":")) return true
    const octet = ipv4(name)
    if (octet) {
      const a = octet[0] ?? 0
      const b = octet[1] ?? 0
      if (a === 10 || a === 127) return true
      if (a === 192 && b === 168) return true
      if (a === 169 && b === 254) return true
      if (a === 172 && b >= 16 && b <= 31) return true
      return false
    }
    const addr = mapped(name)
    if (addr) return local(`http://${addr}`)
    if (!name.includes(":")) return false
    const head = Number.parseInt(name.split(":").at(0) || "0", 16)
    if ((head & 0xfe00) === 0xfc00) return true
    if ((head & 0xffc0) === 0xfe80) return true
    return false
  }

  // A TCP connect tests path liveness without asking the server to answer HTTP,
  // so a busy or slow provider is never mistaken for a dead network.
  function dial(url: string) {
    return new Promise<boolean>((resolve) => {
      const target = URL.parse(url)
      if (!target) return resolve(false)
      const socket = connect({
        host: target.hostname.replace(/^\[|\]$/g, ""),
        port: Number(target.port) || (target.protocol === "https:" ? 443 : 80),
      })
      const timer = setTimeout(() => {
        socket.destroy()
        resolve(false)
      }, PROBE_MS)
      socket.once("connect", () => {
        clearTimeout(timer)
        socket.destroy()
        resolve(true)
      })
      socket.once("error", () => {
        clearTimeout(timer)
        resolve(false)
      })
    })
  }

  /**
   * Probe for the offline guard's connectivity check. The provider's own endpoint
   * is probed at the TCP level — an open socket proves the path is alive however
   * its host resolves. When the socket does not open, the public probe
   * distinguishes a dead network from a provider-specific outage. Local and
   * private endpoints skip that public fallback so air-gapped providers are
   * judged only by their own socket.
   */
  export async function probeProvider(baseURL: string | undefined, fallback: () => Promise<boolean> = probe) {
    if (baseURL && (await dial(baseURL))) return true
    if (baseURL && local(baseURL)) return false
    return fallback()
  }

  async function delay(abort: AbortSignal) {
    if (abort.aborted) return false
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        abort.removeEventListener("abort", onAbort)
        resolve(true)
      }, RESUME_MS)
      function onAbort() {
        clearTimeout(timer)
        resolve(false)
      }
      abort.addEventListener("abort", onAbort, { once: true })
    })
  }

  async function resume(input: { requestID: QuestionID; abort: AbortSignal }) {
    if (!(await delay(input.abort))) return
    const s = await state()
    const req = s.pending.get(input.requestID)
    if (!req || !req.info.restored) return
    await reply({ requestID: input.requestID })
  }

  async function watch(input: { requestID: QuestionID; abort: AbortSignal; baseURL?: string }) {
    while (!input.abort.aborted) {
      await Bun.sleep(POLL_MS)
      if (input.abort.aborted) return
      const s = await state()
      const req = s.pending.get(input.requestID)
      if (!req || req.info.restored) return
      const ok = await probeProvider(input.baseURL).catch(() => false)
      if (!ok) continue
      await restore({ requestID: input.requestID })
      return
    }
  }

  export async function ask(input: { sessionID: SessionID; message: string; abort: AbortSignal; baseURL?: string }) {
    const s = await state()
    const id = QuestionID.ascending()
    const info: Wait = {
      id,
      sessionID: input.sessionID,
      message: input.message,
      restored: false,
      time: {
        created: Date.now(),
      },
    }

    const promise = new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        if (!s.pending.has(id)) return
        input.abort.removeEventListener("abort", onAbort)
        s.pending.delete(id)
        void Bus.publish(s.context, Event.Rejected, {
          sessionID: input.sessionID,
          requestID: id,
        })
        reject(new DOMException("Aborted", "AbortError"))
      }
      s.pending.set(id, {
        info,
        abort: input.abort,
        resolve: () => {
          input.abort.removeEventListener("abort", onAbort)
          resolve()
        },
        reject: (err) => {
          input.abort.removeEventListener("abort", onAbort)
          reject(err)
        },
      })
      input.abort.addEventListener("abort", onAbort, { once: true })
      if (input.abort.aborted) {
        onAbort()
        return
      }
      log.warn("waiting for network", { sessionID: input.sessionID, requestID: id, message: input.message })
      void Bus.publish(s.context, Event.Asked, info)
      void watch({ requestID: id, abort: input.abort, baseURL: input.baseURL }).catch((err) => {
        log.error("restore watch failed", { err, requestID: id })
      })
    })
    return { id, promise }
  }

  export const restore = fn(
    z.object({
      requestID: z.custom<QuestionID>((value) => typeof value === "string" && value.startsWith("que")),
    }),
    async (input) => {
      const s = await state()
      const requestID = input.requestID as QuestionID
      const req = s.pending.get(requestID)
      if (!req || req.info.restored) return
      const time = Date.now()
      req.info.restored = true
      req.info.time = { ...req.info.time, restored: time }
      log.info("network restored", { sessionID: req.info.sessionID, requestID })
      await Bus.publish(s.context, Event.Restored, {
        sessionID: req.info.sessionID,
        requestID: req.info.id,
        time,
      })
      void resume({ requestID, abort: req.abort }).catch((err) => {
        log.error("auto resume failed", { err, requestID })
      })
    },
  )

  export const reply = fn(
    z.object({
      requestID: z.custom<QuestionID>((value) => typeof value === "string" && value.startsWith("que")),
    }),
    async (input) => {
      const s = await state()
      const requestID = input.requestID as QuestionID
      const req = s.pending.get(requestID)
      if (!req) {
        log.warn("reply for unknown request", { requestID })
        return
      }
      s.pending.delete(requestID)
      // kilocode_change start - reconnect failed remote MCP servers after network recovery
      void import("@/effect/app-runtime")
        .then(({ AppRuntime }) =>
          AppRuntime.runPromise(
            Effect.gen(function* () {
              const mcp = yield* MCP.Service
              const statuses = yield* mcp.status()
              yield* Effect.forEach(
                Object.entries(statuses),
                ([name, status]) => {
                  if (status.status !== "failed") return Effect.void
                  return mcp.connect(name).pipe(
                    Effect.catchCause((err) =>
                      Effect.sync(() => {
                        log.error("remote reconnect failed", { name, err })
                      }),
                    ),
                  )
                },
                { concurrency: "unbounded" },
              )
            }),
          ),
        )
        .catch((err) => {
          log.error("failed to get MCP status for reconnect", { err })
        })
      // kilocode_change end
      await Bus.publish(s.context, Event.Replied, {
        sessionID: req.info.sessionID,
        requestID: req.info.id,
      })
      req.resolve()
    },
  )

  export const reject = fn(
    z.object({
      requestID: z.custom<QuestionID>((value) => typeof value === "string" && value.startsWith("que")),
    }),
    async (input) => {
      const s = await state()
      const requestID = input.requestID as QuestionID
      const req = s.pending.get(requestID)
      if (!req) {
        log.warn("reject for unknown request", { requestID })
        return
      }
      s.pending.delete(requestID)
      await Bus.publish(s.context, Event.Rejected, {
        sessionID: req.info.sessionID,
        requestID: req.info.id,
      })
      req.reject(new RejectedError())
    },
  )

  export async function list() {
    return state().then((s) => Array.from(s.pending.values()).map((item) => item.info))
  }

  export class RejectedError extends Error {
    constructor() {
      super("Network reconnect was rejected")
    }
  }
}

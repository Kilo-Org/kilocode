import { RemoteProtocol } from "@/kilo-sessions/remote-protocol"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { RemoteAccessError, remoteAccessError } from "./remote-access"
import NodeWebSocket from "ws"

// lib.dom's constructor hides the upgrade header overload implemented by the Bun CLI runtime.
declare const WebSocket: {
  readonly OPEN: number
  new (url: string, options: { headers: Record<string, string> }): WebSocket
}

export namespace RemoteWS {
  type Socket = WebSocket | NodeWebSocket
  export type SessionInfo = RemoteProtocol.SessionInfo
  /** Sessions a gather left out of the frame, with the reason their attach fails. */
  export type Omitted = Array<{ id: string; reason: string }>

  export type Timers = {
    setTimeout: (fn: () => void, ms?: number) => unknown
    clearTimeout: (t: unknown) => void
    setInterval: (fn: () => void, ms?: number) => unknown
    clearInterval: (t: unknown) => void
  }

  export type Options = {
    url: string
    /** The selected-tenant roster socket: heartbeats carry only session ids and events are not relayed. */
    tenant?: "personal"
    getToken: (signal: AbortSignal) => Promise<string | undefined>
    checkBinding?: () => void
    // kilocode_change - K1 W1: widened return type so the optional `instance`
    // advertisement (RemoteProtocol.Heartbeat.instance) flows through to the
    // wire unchanged when the gatherer provides it. Legacy callers
    // (older test mocks) still satisfy the contract by returning a bare
    // `{ sessions }` shape.
    // `omitted` names sessions left out of this heartbeat (detached root, capacity); their attach waiters fail.
    getSessions: () => Promise<{ sessions: SessionInfo[]; instance?: RemoteProtocol.Heartbeat["instance"]; omitted?: Omitted }>
    log: {
      info: (...args: any[]) => void
      error: (...args: any[]) => void
      warn: (...args: any[]) => void
    }
    onMessage?: (msg: RemoteProtocol.Inbound, interruptCurrent?: () => boolean) => void
    onOpen?: () => void
    onDisconnect?: () => void
    heartbeat?: number
    /** Wraps callbacks that need to run in a specific async context (e.g. Instance.provide) */
    withContext?: <R>(fn: () => R) => Promise<R> | R
    /** Called when the server permanently closes the connection (e.g. auth failure, conflict) */
    onClose?: (code: number, reason: string, failure?: RemoteAccessError) => void
    /** Inactivity timeout in ms — force-close if no inbound message within this window */
    timeout?: number
    /** Injectable timer primitives for deterministic testing. Defaults to globals. */
    timers?: Timers
    /** Injectable clock for deterministic testing. Defaults to Date.now. */
    now?: () => number
    /** Connection-attempt deadline (token acquisition through onopen) in ms. Defaults to 30_000. */
    connectTimeout?: number
    /** Session-gather deadline in ms. Defaults to 15_000. */
    gatherTimeout?: number
    /** Max unresolved gather operations before cycles send degraded heartbeats. Defaults to 4. */
    maxOutstandingGathers?: number
  }

  export type Connection = {
    readonly connectionId: string
    send(msg: RemoteProtocol.Outbound): void
    /**
     * Resolves when a heartbeat built from a FRESH gather has actually been
     * sent over a live socket. Degraded sends and non-live buffered sends
     * leave the returned promise pending; `close()` rejects it.
     *
     * With `requireSessionId`, the relay must also acknowledge ownership
     * of that session in the correlated heartbeat response.
     *
     * When `opts.detachSessionId` is provided, the promise only resolves
     * when the sent fresh payload's session list DOES NOT contain that id
     * (the negative-containment fence used by K1 W1 session-detach).
     * Stale "still contains" cycles are rejected via requeue (handled
     * below) so the detach does not falsely report success while the
     * upstream side still observes the session.
     */
    heartbeat(opts?: { requireSessionId?: string; detachSessionId?: string }): Promise<void>
    close(): void
    readonly connected: boolean
    readonly initialUpgrade?: Promise<void>
  }

  const defaultTimers: Timers = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (t) => clearInterval(t as ReturnType<typeof setInterval>),
  }

  type Gen = { id: number; settled: boolean; opened: boolean }

  export function connect(options: Options): Connection {
    const interval = options.heartbeat ?? 10_000
    const connectionId = crypto.randomUUID()
    const withContext = options.withContext ?? ((fn) => fn())
    const timers = options.timers ?? defaultTimers
    const now = options.now ?? Date.now
    const connectTimeout = options.connectTimeout ?? 30_000
    let acquisition: AbortController | undefined
    let claim: { socket: Socket; id: string; resolve: (ids?: string[]) => void } | undefined
    let ws: Socket | undefined
    const fences = new Map<string, string>()
    const upgrade = options.tenant === undefined ? undefined : Promise.withResolvers<void>()
    void upgrade?.promise.catch(() => undefined)
    let upgraded = false
    let backoff = 1000
    let timer: unknown
    let beat: unknown
    let closed = false
    const buffer: string[] = []
    let beating: Promise<void> | undefined
    let queued = false
    // --- Bounded heartbeat gather with freshness-fenced attach (Path D fix) ---
    // A single never-settling getSessions() must not permanently kill heartbeats.
    // Each cycle bounds the gather with a deadline; on failure it sends a
    // "degraded" heartbeat carrying the last known-good session list so
    // server-side liveness is preserved even when metadata is stale. Callers
    // awaiting heartbeat() (session attach announcements) resolve ONLY when a
    // heartbeat built from a FRESH gather is actually sent over a live socket;
    // degraded sends leave them pending, a transient reconnect keeps them
    // pending (they resolve on the next fresh send over the new socket), and
    // Connection.close() rejects them.
    //
    // Degraded-mode limitation (deliberate, bounded by recovery): while gathers
    // keep failing, session membership/status/title/gitUrl/gitBranch can be
    // stale indefinitely, and sessions created or closed during degradation are
    // reflected only after the first fresh gather succeeds.
    //
    // Attach-announce fencing (AC6): a waiter registered with
    // `requireSessionId` stays pending until a fresh heartbeat whose
    // payload contains that id is sent over a live socket. A fresh
    // gather whose session list omits the required id (e.g. the
    // upstream `get(id)` was filtered by `Effect.orElseSucceed`) does
    // NOT resolve the waiter — it is requeued and re-evaluated on the
    // next fresh cycle. The periodic interval keeps calling
    // `requestCycle`, so recovery is automatic once a fresh gather
    // includes the id. Permanent close (Connection.close) rejects the
    // waiter.
    const gatherTimeout = options.gatherTimeout ?? 15_000
    const maxOutstandingGathers = options.maxOutstandingGathers ?? 4
    let lastGood: SessionInfo[] | undefined
    let outstanding = 0
    let degradedCount = 0
    type Waiter = {
      resolve: () => void
      reject: (err: unknown) => void
      requireSessionId?: string
      detachSessionId?: string
    }
    let waiters: Waiter[] = []

    function makeWaiter(): { promise: Promise<void>; waiter: Waiter } {
      let resolve!: () => void
      let reject!: (err: unknown) => void
      const promise = new Promise<void>((res, rej) => {
        resolve = res
        reject = rej
      })
      return { promise, waiter: { resolve, reject } }
    }

    function rejectWaiters(list: Waiter[], err: unknown) {
      for (const w of list) w.reject(err)
    }

    // One bounded gather. Never throws. Returns the fresh session list (and
    // optional instance advertisement), or undefined to signal a degraded
    // cycle (caller sends last known-good).
    async function gatherOnce(): Promise<
      { sessions: SessionInfo[]; instance?: RemoteProtocol.Heartbeat["instance"]; omitted?: Omitted } | undefined
    > {
      if (outstanding >= maxOutstandingGathers) {
        degradedCount++
        options.log.warn("remote-ws heartbeat gather cap reached, degraded heartbeat", {
          outstanding,
          degraded: degradedCount,
        })
        return undefined
      }
      outstanding++
      let released = false
      const release = () => {
        if (released) return
        released = true
        outstanding--
      }
      // Free the slot on ANY settle — success, rejection, or a late settle after
      // this cycle abandoned it on timeout. A late result is never read below,
      // so an abandoned gather's eventual value is discarded, never emitted.
      const normalized = Promise.resolve()
        .then(() => options.getSessions())
        .then(
          (r) => {
            release()
            return { ok: true as const, sessions: r.sessions, instance: r.instance, omitted: r.omitted }
          },
          (err) => {
            release()
            return { ok: false as const, error: err }
          },
        )
      const outcome = await new Promise<
        | { kind: "ok"; sessions: SessionInfo[]; instance?: RemoteProtocol.Heartbeat["instance"]; omitted?: Omitted }
        | { kind: "err"; error: unknown }
        | { kind: "timeout" }
      >((resolve) => {
        let done = false
        const t = timers.setTimeout(() => {
          if (done) return
          done = true
          resolve({ kind: "timeout" })
        }, gatherTimeout)
        void normalized.then((res) => {
          if (done) return
          done = true
          timers.clearTimeout(t)
          resolve(
            res.ok
              ? { kind: "ok", sessions: res.sessions, instance: res.instance, omitted: res.omitted }
              : { kind: "err", error: res.error },
          )
        })
      })
      if (outcome.kind === "ok") return { sessions: outcome.sessions, instance: outcome.instance, omitted: outcome.omitted }
      degradedCount++
      if (outcome.kind === "err") {
        options.log.warn("remote-ws heartbeat gather rejected, degraded heartbeat", {
          error: String(outcome.error),
          degraded: degradedCount,
        })
      } else {
        options.log.warn("remote-ws heartbeat gather timeout, degraded heartbeat", {
          outstanding,
          degraded: degradedCount,
        })
      }
      return undefined
    }

    function heartbeat(opts?: { requireSessionId?: string; detachSessionId?: string }): Promise<void> {
      if (closed) return Promise.reject(new Error("remote-ws connection closed"))
      const { promise, waiter } = makeWaiter()
      waiter.requireSessionId = opts?.requireSessionId
      waiter.detachSessionId = opts?.detachSessionId
      waiters.push(waiter)
      requestCycle()
      return promise
    }

    async function confirmClaims(socket: Socket, heartbeat: RemoteProtocol.Heartbeat) {
      const id = crypto.randomUUID()
      const { promise, resolve } = Promise.withResolvers<string[] | undefined>()
      const deadline = timers.setTimeout(() => resolve(undefined), 10_000)
      claim = { socket, id, resolve }
      try {
        if (!send({ ...heartbeat, confirmationId: id })) return undefined
        const confirmed = await promise
        if (confirmed === undefined) fences.clear()
        return confirmed
      } finally {
        claim = undefined
        timers.clearTimeout(deadline)
      }
    }

    // Interval-driven ticks call requestCycle directly so the periodic heartbeat
    // never registers a waiter (no waiter accumulation during degradation).
    function requestCycle() {
      queued = true
      runLoop()
    }

    function runLoop() {
      if (beating || closed) return
      beating = Promise.resolve(
        withContext(async () => {
          while (queued && !closed) {
            queued = false
            let cycleWaiters = waiters
            waiters = []
            const fresh = await gatherOnce()
            if (closed || !bindingCurrent()) {
              rejectWaiters(cycleWaiters, new Error("remote-ws connection closed"))
              return
            }
            if (fresh !== undefined) {
              lastGood = fresh.sessions
              // A session left out of this frame cannot be confirmed; fail its attach with the reason instead of requeueing it.
              const reasons = new Map(fresh.omitted?.map((item) => [item.id, item.reason] as const))
              const kept: Waiter[] = []
              for (const w of cycleWaiters) {
                const reason = w.requireSessionId === undefined ? undefined : reasons.get(w.requireSessionId)
                if (reason === undefined) kept.push(w)
                else w.reject(new Error(reason))
              }
              cycleWaiters = kept
              const socket = ws?.readyState === WebSocket.OPEN ? ws : undefined
              // kilocode_change - K1 W1: spread optional `instance` so the
              // instance advertisement propagates to the wire when the
              // gatherer provided it. The `lastGood` cache (degraded
              // fallback) intentionally drops the instance — degraded
              // heartbeats must not echo a stale advertisement.
              // capabilities.attachments is carried from #12394 (mobile file
              // attachments) — an independent additive heartbeat field.
              const heartbeat: RemoteProtocol.Heartbeat = {
                type: "heartbeat",
                protocolVersion: InstallationVersion,
                capabilities: { attachments: true, sessionClone: true, sessionCloneAtMessage: true },
                sessions: fresh.sessions,
                ...(fresh.instance ? { instance: fresh.instance } : {}),
              }
              const needsConfirmation = socket && (options.tenant !== undefined || cycleWaiters.some(w =>
                w.requireSessionId !== undefined && fresh.sessions.some(s => s.id === w.requireSessionId),
              ))
              const confirmed = needsConfirmation && socket ? await confirmClaims(socket, heartbeat) : undefined
              const sentLive = needsConfirmation ? !closed && ws === socket : send(heartbeat)
              if (closed || (needsConfirmation && !bindingCurrent())) {
                rejectWaiters(cycleWaiters, new Error("remote-ws connection closed"))
                return
              }
              if (needsConfirmation && (!confirmed || !sentLive)) {
                rejectWaiters(cycleWaiters, new Error("Relay did not acknowledge session ownership"))
                continue
              }
              if (sentLive) {
                const satisfied: Waiter[] = []
                const unsatisfied: Waiter[] = []
                for (const w of cycleWaiters) {
                  const present = fresh.sessions.some((s) => s.id === w.requireSessionId)
                  const stillPresent = fresh.sessions.some((s) => s.id === w.detachSessionId)
                  if (
                    (w.requireSessionId === undefined || present) &&
                    (w.detachSessionId === undefined || !stillPresent)
                  ) {
                    if (w.requireSessionId !== undefined && !confirmed?.includes(w.requireSessionId)) {
                      w.reject(new Error("Relay did not accept session ownership"))
                      continue
                    }
                    satisfied.push(w)
                  } else {
                    unsatisfied.push(w)
                  }
                }
                for (const w of satisfied) w.resolve()
                if (unsatisfied.length > 0) {
                  waiters = unsatisfied.concat(waiters)
                }
              } else {
                // Buffered because the socket is not open; resolve on the next
                // fresh send over the (re)connected socket.
                waiters = cycleWaiters.concat(waiters)
              }
            } else {
              const heartbeat: RemoteProtocol.Heartbeat = {
                type: "heartbeat",
                protocolVersion: InstallationVersion,
                capabilities: { attachments: true, sessionClone: true, sessionCloneAtMessage: true },
                sessions: options.tenant === undefined ? (lastGood ?? []) : [],
              }
              if (options.tenant === undefined) send(heartbeat)
              else if (ws?.readyState === WebSocket.OPEN) await confirmClaims(ws, heartbeat)
              waiters = cycleWaiters.concat(waiters)
              if (closed) {
                rejectWaiters(waiters, new Error("remote-ws connection closed"))
                waiters = []
              }
            }
          }
        }),
      )
        .catch((err) => options.log.error("remote-ws heartbeat loop failed", { error: String(err) }))
        .finally(() => {
          beating = undefined
          if (queued && !closed) runLoop()
        })
    }

    function startHeartbeat() {
      stopHeartbeat()
      beat = timers.setInterval(() => requestCycle(), interval)
    }

    function stopHeartbeat() {
      if (beat) timers.clearInterval(beat)
      beat = undefined
    }

    let activity = now()
    let watchdog: unknown
    const timeout = options.timeout ?? 30_000

    function startWatchdog() {
      stopWatchdog()
      watchdog = timers.setInterval(
        () => {
          if (now() - activity > timeout) {
            options.log.warn("remote-ws activity timeout, forcing reconnect")
            stopWatchdog()
            ws?.close(4000, "activity timeout")
          }
        },
        Math.min(interval, timeout),
      )
    }

    function stopWatchdog() {
      if (watchdog) timers.clearInterval(watchdog)
      watchdog = undefined
    }

    // Connect-attempt deadline (covers token acquisition through onopen).
    let connectDeadline: unknown
    let currentGen = 0

    function startConnectDeadline(g: Gen) {
      stopConnectDeadline()
      connectDeadline = timers.setTimeout(() => {
        connectDeadline = undefined
        if (closed || g.settled) return
        options.log.warn("remote-ws connect attempt deadline, will retry", { gen: g.id })
        if (acquisition) {
          acquisition.abort()
          return
        }
        const socket = ws
        ws = undefined
        scheduleRetry(g)
        socket?.close(4001, "connect timeout")
      }, connectTimeout)
    }

    function stopConnectDeadline() {
      if (connectDeadline) timers.clearTimeout(connectDeadline)
      connectDeadline = undefined
    }

    // Single fenced retry owner: exactly one of {token-failure, connect-deadline,
    // onclose, sync-throw} may schedule a retry for a given generation.
    function scheduleRetry(g: Gen, retryAfterSeconds?: number, failure?: RemoteAccessError) {
      if (closed || g.settled) return
      if (upgrade && !upgraded) {
        stop(1013, "roster upgrade failed", failure ?? remoteAccessError(undefined))
        return
      }
      g.settled = true
      stopConnectDeadline()
      schedule(retryAfterSeconds)
    }


    function stop(code: number, reason: string, failure?: RemoteAccessError) {
      close(upgrade && failure ? failure : new Error("remote-ws connection permanently closed"))
      void withContext(() => options.onClose?.(code, reason, failure))
    }

    function bindingCurrent() {
      try {
        options.checkBinding?.()
        return true
      } catch (error) {
        const failure = remoteAccessError(error)
        if (failure.outcome === "reconnect_required" || failure.outcome === "signed_out") {
          stop(4401, "account changed", failure)
        } else {
          ws?.close(1013, "account unavailable")
        }
        return false
      }
    }

    async function open() {
      if (closed) return
      const g: Gen = { id: ++currentGen, settled: false, opened: false }
      startConnectDeadline(g)
      try {
        let token: string | undefined
        const pending = new AbortController()
        acquisition = pending
        try {
          token = await options.getToken(pending.signal)
        } catch (err) {
          if (closed || g.settled) return
          const failure = remoteAccessError(err)
          if (failure.outcome === "signed_out" || failure.outcome === "reconnect_required") {
            stop(4401, "account authorization failed", failure)
            return
          }
          options.log.warn("remote-ws credential unavailable, will retry", { gen: g.id, outcome: failure.outcome })
          scheduleRetry(g, failure.retryAfterSeconds, failure)
          return
        } finally {
          acquisition = undefined
        }
        if (closed || g.settled) return
        if (pending.signal.aborted) {
          scheduleRetry(g)
          return
        }
        if (!token) {
          stop(4401, "signed out", new RemoteAccessError("signed_out", "Sign in to Kilo. Run `kilo account login`."))
          return
        }
        const endpoint =
          options.tenant === undefined
            ? `${options.url}/api/user/cli?connectionId=${connectionId}`
            : `${options.url}/api/user/cli/roster`
        options.log.info("remote-ws connecting", {
          connectionId,
          gen: g.id,
          endpoint,
        })
        let socket: Socket
        try {
          const headers = { Authorization: `Bearer ${token}` }
          if (options.tenant === undefined) {
            socket = new WebSocket(endpoint, { headers })
          } else {
            const roster = new NodeWebSocket(endpoint, {
              headers: { ...headers, "X-Kilo-Roster-Tenant": options.tenant },
            })
            roster.on("unexpected-response", (_request, response) => {
              if (ws !== roster || closed || g.settled) return
              const status = response.statusCode
              if (status === 401 || status === 403) {
                stop(4401, "roster authorization refused", new RemoteAccessError(
                  "reconnect_required", "Reconnect your Kilo account. Run `kilo account logout`, then `kilo account login`.",
                ))
                return
              }
              const retryAfter = response.headers["retry-after"]
              const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined
              const failure = status === 429
                ? new RemoteAccessError("rate_limited", "Kilo is rate-limiting remote access. Try again shortly.", seconds)
                : new RemoteAccessError("unavailable", "Could not connect to the personal roster. Try again.")
              ws = undefined
              scheduleRetry(g, seconds, failure)
              roster.close()
            })
            socket = roster
          }
        } catch (err) {
          if (closed) return
          options.log.warn("remote-ws constructor threw, will retry", { gen: g.id, error: String(err) })
          scheduleRetry(g)
          return
        }
        ws = socket

        socket.onopen = () => {
          if (g.settled || ws !== socket || closed) {
            socket.close()
            return
          }
          if (!bindingCurrent()) return
          g.opened = true
          upgraded = true
          upgrade?.resolve()
          stopConnectDeadline()
          options.log.info("remote-ws connected", { gen: g.id, buffered: buffer.length })
          backoff = 1000
          for (const msg of buffer) socket.send(msg)
          buffer.length = 0
          void withContext(() => options.onOpen?.())
          activity = now()
          startHeartbeat()
          startWatchdog()
          if (waiters.length > 0) requestCycle()
        }

        socket.onmessage = (event: { data: unknown }) => {
          if (g.settled || ws !== socket || closed) return
          if (!bindingCurrent()) return
          activity = now()
          const raw = String(event.data)
          let json: unknown
          try {
            json = JSON.parse(raw)
          } catch {
            options.log.warn("remote-ws invalid JSON", { bytes: raw.length })
            return
          }
          const preview = RemoteProtocol.Preview.safeParse(json)
          options.log.info("remote-ws received", { bytes: raw.length, ...preview.data })
          const parsed = RemoteProtocol.Inbound.safeParse(json)
          if (!parsed.success) {
            options.log.warn("remote-ws message parse failed", { error: parsed.error })
            return
          }
          const msg = parsed.data
          if (msg.type === "heartbeat_ack" && claim?.socket === socket && claim.id === msg.confirmationId) {
            if (options.tenant !== undefined) {
              fences.clear()
              for (const { sessionId, fence } of msg.confirmedClaims ?? []) fences.set(sessionId, fence)
              claim.resolve(msg.confirmedClaims?.map(({ sessionId }) => sessionId))
            } else claim.resolve(msg.confirmedSessionIds)
          }
          if (options.tenant === undefined) {
            options.onMessage?.(msg)
            return
          }
          if (msg.type !== "command" || msg.command !== "interrupt" || !msg.sessionId) return
          const target = RemoteProtocol.RosterInterrupt.safeParse(msg.data)
          if (!target.success) return
          const sessionId = msg.sessionId
          const { fence, expiresAt } = target.data
          const current = () => ws === socket && !closed && now() < expiresAt && fences.get(sessionId) === fence && bindingCurrent()
          if (current()) options.onMessage?.(msg, current)
        }

        socket.onclose = (event: { code: number; reason: string }) => {
          if (ws !== socket) return
          fences.clear()
          claim?.resolve()
          stopConnectDeadline()
          options.log.info("remote-ws closed", { code: event.code, reason: event.reason, gen: g.id })
          ws = undefined
          stopHeartbeat()
          stopWatchdog()
          if (closed) return
          if (event.code === 4401 || event.code === 4403 || event.code === 4409) {
            options.log.warn("remote-ws closed permanently", {
              code: event.code,
              reason: event.reason,
            })
            const failure = event.code === 4401 || event.code === 4403
              ? new RemoteAccessError("reconnect_required", "Reconnect your Kilo account. Run `kilo account logout`, then `kilo account login`.")
              : undefined
            stop(event.code, event.reason, failure)
            return
          }
          if (g.opened) void withContext(() => options.onDisconnect?.())
          scheduleRetry(g)
        }

        socket.onerror = () => {
          if (g.settled || ws !== socket || closed) return
          options.log.error("remote-ws socket error", { gen: g.id })
        }
      } catch (err) {
        if (closed) return
        options.log.warn("remote-ws open threw, will retry", { gen: g.id, error: String(err) })
        scheduleRetry(g)
      }
    }

    function schedule(retryAfterSeconds = 0) {
      if (closed) return
      timer = timers.setTimeout(() => open(), Math.max(backoff, retryAfterSeconds * 1000))
      backoff = Math.min(backoff * 2, 60000)
    }

    function send(msg: RemoteProtocol.Outbound) {
      if (closed || !bindingCurrent()) return false
      if (options.tenant !== undefined && msg.type === "event") return false
      if (options.tenant !== undefined && msg.type === "heartbeat") {
        const advertised = new Set(msg.sessions.map(session => session.id))
        for (const id of fences.keys()) if (!advertised.has(id)) fences.delete(id)
      }
      const raw = JSON.stringify(
        options.tenant !== undefined && msg.type === "heartbeat"
          ? {
              type: "heartbeat",
              instanceId: connectionId,
              sessionIds: msg.sessions.map((session) => session.id),
              ...(msg.confirmationId === undefined ? {} : { confirmationId: msg.confirmationId }),
            }
          : msg,
      )
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(raw)
        return true
      }
      if (options.tenant !== undefined) return false
      buffer.push(raw)
      if (buffer.length > 200) buffer.shift()
      return false
    }

    function close(error = new Error("remote-ws connection closed")) {
      closed = true
      upgrade?.reject(remoteAccessError(error))
      fences.clear()
      acquisition?.abort()
      claim?.resolve()
      buffer.length = 0
      lastGood = undefined
      queued = false
      stopHeartbeat()
      stopWatchdog()
      stopConnectDeadline()
      if (timer) timers.clearTimeout(timer)
      if (ws) ws.close()
      const pending = waiters
      waiters = []
      rejectWaiters(pending, error)
    }

    void open()

    return {
      get connectionId() {
        return connectionId
      },
      initialUpgrade: upgrade?.promise,
      send,
      heartbeat,
      close,
      get connected() {
        return ws?.readyState === WebSocket.OPEN
      },
    }
  }
}

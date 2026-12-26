import { ulid } from "ulid"
import type * as SDK from "@kilocode/sdk/v2"
import type { KiloSession } from "@/kilocode/session"

export namespace IngestQueue {
  export type Client = {
    url: string
    fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  }

  export type CloseReason = KiloSession.CloseReason

  export type Data =
    | {
        type: "kilo_meta"
        data: {
          platform: string
          orgId?: string
          gitUrl?: string
          gitBranch?: string
        }
      }
    | {
        type: "session"
        data: SDK.Session
      }
    | {
        type: "message"
        data: SDK.Message
      }
    | {
        type: "part"
        data: SDK.Part
      }
    | {
        type: "session_diff"
        orgId?: string | null
        data: SDK.SnapshotFileDiff[]
      }
    | {
        type: "model"
        data: SDK.Model[]
      }
    | {
        type: "session_open"
        data: Record<string, never>
      }
    | {
        type: "session_close"
        data: {
          reason: CloseReason
          turnId?: string
          requestedModel?: { providerID: string; modelID: string; variant?: string }
          isAuto?: boolean
          continuationIds?: readonly string[]
        }
      }
    | {
        type: "session_status"
        data: SessionStatus & (SessionStatusSnapshot | SessionStatusTransition)
      }
    | {
        type: "session_pr_link"
        data: { platform: string | null; prUrl: string | null; prNumber: number | null }
      }
    | {
        type: "agent_notification"
        data: { id: string; message: string }
      }

  type StatusName = "idle" | "busy" | "question" | "permission" | "retry" | "scheduled"

  type SessionStatus = {
    status: StatusName
    // scheduled wakeups: the ISO-8601 due time, present only with status
    // "scheduled".
    scheduledAt?: string
  }

  // Historical snapshots omit onset; known transitions replay this whole tuple unchanged.
  type SessionStatusSnapshot = { occurredAt?: never; previousStatus?: never; transitionId?: never }

  type SessionStatusTransition = {
    occurredAt: string
    previousStatus: StatusName | null
    transitionId: string
  }

  type Share = {
    ingestPath: string
  }

  type Timer = ReturnType<typeof setTimeout>

  /**
   * Keyed batch items, each mapped to the account lease of the acknowledged work that alone wants it. An item a
   * background update also wrote has no owner.
   */
  type Owners = Map<string, AbortSignal>

  /**
   * One flush of a session's batch. When the lease of an owned item retires, `stop` aborts the upload; the
   * retired work's items are dropped and every other item goes back to the queue.
   */
  type Flight = {
    sessionId: string
    entries: [string, Data][]
    owners: Owners
    leases: Set<AbortSignal>
    stop: AbortController
    release: (() => void)[]
  }

  export type Options = {
    getShare: (sessionId: string) => Promise<Share | undefined>
    getClient: (sessionId: string) => Promise<Client | undefined>
    prepare?: (client: Client, items: Data[]) => Promise<Data[]>
    onAuthError?: () => void
    log: {
      info?: (message: string, data: Record<string, unknown>) => void
      error: (message: string, data: Record<string, unknown>) => void
    }
    now?: () => number
    setTimeout?: (fn: () => void, ms: number) => Timer
    clearTimeout?: (timer: Timer) => void
  }

  export function create(options: Options) {
    // Per-session debounce/flush queue.
    //
    // The share ingest endpoint is updated very frequently (streaming message parts, diffs, etc.).
    // To avoid spamming the server, we coalesce updates and flush at most once per ~1s per session.
    //
    // `due` is the earliest time we should flush; it is also used to respect backoff when retries are
    // active. A later `due` always wins over an earlier one for non-terminal batches. Terminal batches
    // (`session_close`) may pull the flush earlier.
    const queue = new Map<
      string,
      { timeout: Timer; due: number; data: Map<string, Data>; client: Client; owners: Owners }
    >()

    // Per-session retry state.
    //
    // We keep retry logic intentionally simple and local:
    // - Only retry a small set of transient errors (network, 429, 5xx, etc.)
    // - Use exponential backoff with a small max budget to prevent infinite loops/log spam
    // - Store `until` so sync() can avoid scheduling a flush before backoff expires
    const retry = new Map<string, { count: number; until: number }>()

    // In-flight flushes. flush() deletes the queue entry before I/O, so an empty queue is not
    // quiescence — drain must join these too.
    const inflight = new Map<Promise<void>, Flight>()

    // Retain only unsuccessful outcomes. Successful sessions need no entry;
    // settle also joins their in-flight work and checks their pending queue.
    const outcome = new Map<string, "failed" | "retry">()

    // Drain falls back to the batch's client and the per-session share when
    // fresh resolution fails during teardown.
    const shares = new Map<string, Share>()

    // Shutdown mode: one attempt per item, no re-enqueue, use cached client/share on resolution failure.
    let shutting = false

    const now = options.now ?? (() => Date.now())
    const set = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
    const clear = options.clearTimeout ?? ((timer) => clearTimeout(timer))

    function retryable(status: number) {
      // Retry only statuses that are likely transient.
      if (status === 408) return true
      if (status === 409) return true
      if (status === 425) return true
      if (status === 429) return true
      if (status >= 500) return true
      return false
    }

    function backoff(count: number) {
      // Exponential backoff capped to keep the system responsive.
      const clamped = Math.min(count, 6)
      return Math.min(60_000, 1_000 * 2 ** (clamped - 1))
    }

    function id(value: unknown) {
      if (!value) return undefined
      if (typeof value !== "object") return undefined
      if (!("id" in value)) return undefined
      const result = (value as { id?: unknown }).id
      if (typeof result === "string" && result.length > 0) return result
      return undefined
    }

    function key(item: Data) {
      // Stable keys are important so updates for the same entity collapse to a single queued item.
      // If we can't derive a stable key, we fall back to a random key (ulid) so the item is still sent.
      if (item.type === "kilo_meta") return "kilo_meta"
      if (item.type === "session") return "session"
      if (item.type === "session_diff") return "session_diff"
      if (item.type === "session_open") return "session_open"
      if (item.type === "session_close") return item.data.turnId ? `session_close:${item.data.turnId}` : "session_close"
      if (item.type === "session_status") {
        return item.data.transitionId ? `session_status:${item.data.transitionId}` : "session_status"
      }
      if (item.type === "session_pr_link") return "session_pr_link"

      if (item.type === "message") {
        const value = id(item.data)
        return value ? `message:${value}` : ulid()
      }

      if (item.type === "part") {
        const value = id(item.data)
        return value ? `part:${value}` : ulid()
      }

      if (item.type === "agent_notification") {
        return `agent_notification:${item.data.id}`
      }

      const models = item.data
        .map((m) => `${m.providerID}:${m.id}`)
        .sort()
        .join(",")
      return models.length > 0 ? `model:${models}` : ulid()
    }

    function schedule(
      sessionId: string,
      due: number,
      data: Map<string, Data>,
      client: Client,
      terminal: boolean,
      owners: Owners,
    ) {
      const existing = queue.get(sessionId)
      if (existing) {
        existing.client = client
        // Non-terminal: only move the flush later (e.g., to respect backoff).
        // Terminal (`session_close`): may pull the flush earlier so the tail is not left behind.
        if (!terminal && existing.due >= due) return
        clear(existing.timeout)
      }

      const wait = Math.max(0, due - now())
      const timeout = set(() => {
        void flush(sessionId)
      }, wait)
      queue.set(sessionId, { timeout, due, data, client, owners })
    }

    function enqueue(
      sessionId: string,
      entries: Iterable<readonly [string, Data]>,
      client: Client,
      mode: "overwrite" | "fill",
      due: number,
      terminal = false,
      owner: (key: string) => AbortSignal | undefined = () => undefined,
    ) {
      const existing = queue.get(sessionId)
      const data = existing?.data ?? new Map<string, Data>()
      const owners = existing?.owners ?? new Map<string, AbortSignal>()
      for (const [k, item] of entries) {
        // An item stays owned by acknowledged work only while no background update wants it too.
        const lease = owner(k)
        // fill: retry requeue (never clobber newer updates that arrived while a flush was in-flight). The newer
        // value still serves a background retry of the same key, so it no longer belongs only to that work.
        if (mode === "fill" && data.has(k)) {
          if (!lease) owners.delete(k)
          continue
        }
        // overwrite: normal event updates (newer data should win)
        if (!lease) owners.delete(k)
        else if (!data.has(k) || owners.has(k)) owners.set(k, lease)
        data.set(k, item)
      }
      schedule(sessionId, due, data, existing && mode === "fill" ? existing.client : client, terminal, owners)
    }

    function requeue(flight: Flight, entries: [string, Data][], client: Client, delay: number) {
      if (shutting) return
      enqueue(flight.sessionId, entries, client, "fill", now() + delay, false, (k) => flight.owners.get(k))
    }

    /** Binds `flight` to `lease`: once the lease retires, the flight's upload stops. */
    function claim(flight: Flight, lease: AbortSignal) {
      if (flight.leases.has(lease)) return
      flight.leases.add(lease)
      if (lease.aborted) return flight.stop.abort()
      const stop = () => flight.stop.abort()
      lease.addEventListener("abort", stop, { once: true })
      flight.release.push(() => lease.removeEventListener("abort", stop))
    }

    async function flush(sessionId: string) {
      // Flush is scheduled by sync() and sends the currently queued payload.
      //
      // Note: we delete the queue entry before the network call so that new incoming events can start
      // a fresh debounce window immediately.
      const queued = queue.get(sessionId)
      if (!queued) return

      clear(queued.timeout)
      queue.delete(sessionId)

      // Items of retired acknowledged work are dropped; background items in the same batch still flush.
      for (const [k, lease] of queued.owners) {
        if (!lease.aborted) continue
        queued.data.delete(k)
        queued.owners.delete(k)
      }
      if (queued.data.size === 0) return

      const flight: Flight = {
        sessionId,
        entries: Array.from(queued.data),
        owners: queued.owners,
        leases: new Set(),
        stop: new AbortController(),
        release: [],
      }
      for (const lease of queued.owners.values()) claim(flight, lease)
      const done = run(flight, queued.client)
      inflight.set(done, flight)
      try {
        await done
      } finally {
        inflight.delete(done)
        for (const release of flight.release) release()
      }
    }

    async function resolveShare(sessionId: string) {
      const fresh = await options.getShare(sessionId).catch(() => undefined)
      if (fresh) shares.set(sessionId, fresh)
      return fresh ?? (shutting ? shares.get(sessionId) : undefined)
    }

    async function resolveClient(sessionId: string, fallback: Client) {
      // Preserve normal-path throw → outer catch logging; only swallow during shutdown so the
      // cached client can be used.
      const fresh = await options.getClient(sessionId).catch((error) => {
        if (!shutting) throw error
        return undefined
      })
      return fresh ?? (shutting ? fallback : undefined)
    }

    async function run(flight: Flight, fallback: Client) {
      const { sessionId } = flight
      const items = flight.entries.map(([, item]) => item)
      const stopped = flight.stop.signal
      // Once an owning lease retires, the upload stops: that acknowledged work has already failed and the
      // account no longer owns it, so its items are dropped, never retried. Background items are requeued.
      const retired = (client: Client) => {
        if (!stopped.aborted) return false
        options.log.error("share sync stopped", { sessionId, reason: "account lease retired" })
        retry.delete(sessionId)
        outcome.set(sessionId, "failed")
        const kept = flight.entries.filter(([k]) => !flight.owners.get(k)?.aborted)
        if (kept.length > 0) requeue(flight, kept, client, 0)
        return true
      }
      try {
        const client = await resolveClient(sessionId, fallback)
        if (!client) {
          outcome.set(sessionId, "failed")
          if (shutting) options.log.error("ingest drain skipped", { sessionId, reason: "no client" })
          return
        }
        const share = await resolveShare(sessionId)
        if (!share) {
          outcome.set(sessionId, "failed")
          if (shutting) options.log.error("ingest drain skipped", { sessionId, reason: "no share" })
          return
        }

        const payload = options.prepare ? await options.prepare(client, items) : items

        if (options.log.info) {
          const types = items.map((d) => d.type).join(",")
          options.log.info("ingest flush", {
            sessionId,
            url: `${client.url}${share.ingestPath}?v=2`,
            items: items.length,
            types,
          })
        }

        if (retired(client)) return
        const response = await client
          .fetch(`${client.url}${share.ingestPath}?v=2`, {
            method: "POST",
            body: JSON.stringify({
              data: payload,
            }),
            signal: stopped,
          })
          .catch(() => undefined)
        if (!response?.ok && retired(client)) return

        if (!response) {
          // Network failures are assumed transient; retry with backoff and a small budget.
          // Shutdown: one attempt only — log and drop so the process can exit.
          if (shutting) {
            options.log.error("share sync failed", { sessionId, error: "network", shutdown: true })
            return
          }

          const count = (retry.get(sessionId)?.count ?? 0) + 1
          if (count > 6) {
            options.log.error("share sync failed", { sessionId, error: "retry budget exceeded" })
            retry.delete(sessionId)
            outcome.set(sessionId, "failed")
            return
          }

          const delay = backoff(count)
          retry.set(sessionId, { count, until: now() + delay })
          outcome.set(sessionId, "retry")
          options.log.error("share sync failed", { sessionId, error: "network", attempt: count, retryInMs: delay })
          requeue(flight, flight.entries, client, delay)
          return
        }

        if (response.ok) {
          options.log.info?.("ingest flush ok", { sessionId, items: items.length })
          retry.delete(sessionId)
          outcome.delete(sessionId)
          return
        }

        if (response.status === 401 || response.status === 403) {
          // Non-retryable until credentials are fixed.
          options.onAuthError?.()
          options.log.error("share sync failed", {
            sessionId,
            status: response.status,
            statusText: response.statusText,
          })
          retry.delete(sessionId)
          outcome.set(sessionId, "failed")
          return
        }

        if (!retryable(response.status)) {
          // Permanent-ish failures (eg. 404 due to bad ingestPath) should not loop forever.
          options.log.error("share sync failed", {
            sessionId,
            status: response.status,
            statusText: response.statusText,
          })
          retry.delete(sessionId)
          outcome.set(sessionId, "failed")
          return
        }

        if (shutting) {
          options.log.error("share sync failed", {
            sessionId,
            status: response.status,
            statusText: response.statusText,
            shutdown: true,
          })
          return
        }

        const current = retry.get(sessionId)
        const count = (current?.count ?? 0) + 1
        if (count > 6) {
          options.log.error("share sync failed", { sessionId, error: "retry budget exceeded" })
          retry.delete(sessionId)
          outcome.set(sessionId, "failed")
          return
        }

        const delay = backoff(count)
        retry.set(sessionId, { count, until: now() + delay })
        outcome.set(sessionId, "retry")
        options.log.error("share sync failed", {
          sessionId,
          status: response.status,
          statusText: response.statusText,
          attempt: count,
          retryInMs: delay,
        })
        requeue(flight, flight.entries, client, delay)
      } catch (error) {
        outcome.set(sessionId, "failed")
        options.log.error("share sync failed", { sessionId, error })
      }
    }

    async function sync(sessionId: string, data: Data[], lease?: AbortSignal) {
      // sync() is called by event handlers and is intentionally cheap:
      // - If sharing isn't configured (no token / disabled), we skip queueing.
      // - Otherwise, merge into the pending queue entry.
      //   The next flush is scheduled ~1s after the first queued event (throttled), but never earlier
      //   than the current backoff window (if retries are active).
      // - A batch containing session_close is terminal: flush ASAP (respecting backoff only).
      // Returns true when the item was queued, false when skipped (no client) so
      // callers can defer dedupe bookkeeping until the item is actually accepted.
      // `lease` is the account lease of acknowledged work: a retired lease skips
      // the batch, and items only it wrote are dropped once it retires.
      const client = await options.getClient(sessionId)
      if (!client) {
        outcome.set(sessionId, "failed")
        return false
      }
      if (lease?.aborted) return false

      if (options.log.info) {
        const types = data.map((d) => d.type).join(",")
        options.log.info("ingest sync", { sessionId, types })
      }

      const terminal = data.some((item) => item.type === "session_close")
      const until = retry.get(sessionId)?.until ?? 0
      // Terminal batches do not inherit the open debounce window — only backoff.
      const base = terminal ? now() : (queue.get(sessionId)?.due ?? now() + 1000)
      const due = Math.max(base, until)
      enqueue(
        sessionId,
        data.map((item) => [key(item), item] as const),
        client,
        "overwrite",
        due,
        terminal,
        () => lease,
      )
      return true
    }

    /**
     * Acknowledged settlement for Continue-in-Cloud. Flush every requested
     * session's pending queue once it is due, join started/in-flight flushes
     * before judging an outcome, and succeed only when each session's queue is
     * empty and its last flush resolved. A backed-off retry is waited on (never
     * flushed early, so backoff is not burned in milliseconds) until the
     * timeout; a permanent failure fails at once. Unlike `drain`, this never
     * switches the queue into shutdown mode.
     *
     * `lease` is the account lease of the acknowledged work: once it retires,
     * settlement fails at once. Items only that work wrote are dropped by the
     * flush (see `enqueue`); background items of the same sessions, and other
     * sessions' batches, stay queued.
     */
    async function settle(sessionIds: string[], timeoutMs = 15_000, lease?: AbortSignal) {
      const ids = [...new Set(sessionIds)]
      const deadline = now() + timeoutMs
      const retired = Promise.withResolvers<void>()
      const onRetired = () => retired.resolve()
      if (lease?.aborted) onRetired()
      lease?.addEventListener("abort", onRetired, { once: true })
      // Race work against a bounded wait and the lease, and always clear the
      // timer so a settled race does not leak a pending fake/real timer.
      const wait = async (ms: number, work?: Promise<unknown>) => {
        let timer: Timer | undefined
        const timeout = new Promise<void>((resolve) => {
          timer = set(() => resolve(), ms)
        })
        await Promise.race([timeout, retired.promise, ...(work ? [work] : [])])
        if (timer !== undefined) clear(timer)
      }
      const due = (id: string) => retry.get(id)?.until ?? 0
      // Only flush a session whose backoff window has elapsed. Flushing a
      // backed-off session resets its timer and would spend the whole retry
      // budget within the settle timeout.
      const kick = () => {
        for (const id of ids) {
          if (!queue.has(id)) continue
          if (now() < due(id)) continue
          void flush(id)
        }
      }

      try {
        kick()

        while (true) {
          if (lease?.aborted) return { ok: false as const, reason: "cancelled" as const }
          // Join the selected sessions' flushes before reading an outcome, so a stale
          // `failed`/`retry` value from a prior attempt is never judged.
          const pending = Array.from(inflight)
            .filter(([, flight]) => ids.includes(flight.sessionId))
            .map(([work]) => work)
          if (pending.length > 0) {
            const left = deadline - now()
            if (left <= 0) return { ok: false as const, reason: "timeout" as const }
            await wait(left, Promise.allSettled(pending))
            kick()
            continue
          }

          if (ids.some((id) => outcome.get(id) === "failed")) return { ok: false as const, reason: "failed" as const }
          if (ids.every((id) => !queue.has(id) && (outcome.get(id) ?? "ok") === "ok")) return { ok: true as const }

          const left = deadline - now()
          if (left <= 0) return { ok: false as const, reason: "timeout" as const }

          // Wait until the earliest backoff window elapses, or a scheduled flush
          // timer fires, then re-kick.
          const next = ids.reduce<number | undefined>((min, id) => {
            if (!queue.has(id)) return min
            const until = due(id)
            return min === undefined || until < min ? until : min
          }, undefined)
          if (next === undefined) return { ok: false as const, reason: "failed" as const }

          await wait(Math.max(0, Math.min(next, deadline) - now()))
          kick()
        }
      } finally {
        lease?.removeEventListener("abort", onRetired)
      }
    }

    async function drain(bound = 3_000) {
      shutting = true
      const deadline = now() + bound

      for (const sessionId of Array.from(queue.keys())) {
        void flush(sessionId)
      }

      while (queue.size > 0 || inflight.size > 0) {
        for (const sessionId of Array.from(queue.keys())) {
          void flush(sessionId)
        }

        if (now() >= deadline) {
          options.log.error("ingest drain timed out", {
            queue: queue.size,
            inflight: inflight.size,
            bound,
          })
          return
        }

        if (inflight.size === 0) continue

        const pending = Array.from(inflight.keys())
        const left = Math.max(0, deadline - now())
        let timer: Timer | undefined
        const timeout = new Promise<void>((resolve) => {
          timer = set(() => resolve(), left)
        })
        await Promise.race([Promise.allSettled(pending), timeout])
        if (timer !== undefined) clear(timer)
      }
    }

    return {
      sync,
      flush,
      settle,
      drain,
    } as const
  }
}

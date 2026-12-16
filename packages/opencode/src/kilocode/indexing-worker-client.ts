import type {
  IndexingConfigInput,
  IndexingTelemetryEvent,
  VectorStoreSearchResult,
} from "@kilocode/kilo-indexing/engine"
import type { IndexingStatus } from "@kilocode/kilo-indexing/status"
import { zeroID } from "@opencode-ai/core/kilocode/zero-id"
import { withTimeout } from "@/util/timeout"
import {
  decodeError,
  encodeError,
  type Embedding,
  type EmbeddingOutcome,
  type EmbeddingReply,
  type EmbeddingResponse,
  type Event,
  type Log,
  type Message,
  type Request,
  type Result,
} from "./indexing-worker-protocol"
import type { IndexingWarning } from "./indexing-warning"

declare global {
  const KILO_INDEXING_WORKER_PATH: string
}

export namespace IndexingWorker {
  export type Transport =
    | { beforeEmbedding(): Promise<void> }
    | {
        managed(body: string, signal: AbortSignal, validationTimeoutMs?: number): Promise<EmbeddingResponse>
        checkCurrent(): void
      }

  export type Hooks = {
    status(status: IndexingStatus): void
    telemetry(event: IndexingTelemetryEvent): void
    warning(warning: IndexingWarning): void
    log(event: Log): void
    failure(err: unknown): void
    transport?: Transport
  }

  export type Driver = {
    init(input: IndexingConfigInput, baselineDirectory?: string): Promise<IndexingStatus>
    search(query: string, directoryPrefix?: string): Promise<VectorStoreSearchResult[]>
    dispose(): Promise<void>
  }

  export type Factory = (directory: string, root: string, hooks: Hooks) => Driver

  type Host = Driver & {
    use(hooks: Hooks): void
    event(message: Event): void
    embedding(message: Embedding, send: (result: EmbeddingOutcome) => void): Promise<void>
    fail(err: unknown): void
  }

  type Outgoing =
    | Omit<Extract<Request, { method: "init" }>, "id">
    | Omit<Extract<Request, { method: "search" }>, "id">
    | Omit<Extract<Request, { method: "clear" }>, "id">
    | Omit<Extract<Request, { method: "dispose" }>, "id">

  type Channel = {
    task: Worker
    pending: Map<number, { resolve(message: Result): void; reject(err: unknown): void }>
    hosts: Map<string, Host>
    id: number
    stopped: boolean
    fail(err: unknown): void
  }

  const pool = new Map<string, Host>()
  let shared: Channel | undefined

  const stale = "Indexing configuration is no longer current."

  const channel = () => {
    if (shared && !shared.stopped) return shared

    const file =
      typeof KILO_INDEXING_WORKER_PATH !== "undefined"
        ? KILO_INDEXING_WORKER_PATH
        : new URL("./indexing-worker.ts", import.meta.url)
    const state: Channel = {
      task: new Worker(file, { ref: false }),
      pending: new Map(),
      hosts: new Map(),
      id: 0,
      stopped: false,
      fail: (err) => fail(err),
    }

    const fail = (err: unknown) => {
      if (state.stopped) return
      state.stopped = true
      state.task.terminate()
      for (const item of state.pending.values()) item.reject(err)
      state.pending.clear()
      for (const host of state.hosts.values()) host.fail(err)
      state.hosts.clear()
      pool.clear()
      if (shared === state) shared = undefined
    }

    state.task.onmessage = (event: MessageEvent<Message>) => {
      const message = event.data
      if (message.type === "embedding") {
        const host = state.hosts.get(message.key)
        const send = (result: EmbeddingOutcome) => {
          if (state.stopped) return
          const reply: EmbeddingReply = { type: "embedding-reply", id: message.id, ...result }
          state.task.postMessage(reply, result.ok && result.response?.body ? [result.response.body] : [])
        }
        if (!host) {
          send({ ok: false, error: encodeError(new Error(stale)) })
          return
        }
        void host.embedding(message, send).catch((err) => send({ ok: false, error: encodeError(err) }))
        return
      }
      if (message.type === "event") {
        if (message.key) {
          state.hosts.get(message.key)?.event(message)
          return
        }
        for (const host of state.hosts.values()) host.event(message)
        return
      }

      const request = state.pending.get(message.id)
      if (!request) return
      state.pending.delete(message.id)
      if (message.ok) {
        request.resolve(message)
        return
      }
      request.reject(decodeError(message.error))
    }
    state.task.onerror = (event) => fail(event.error ?? new Error(event.message))
    state.task.addEventListener("close", () => fail(new Error("Indexing worker exited.")))
    shared = state
    return state
  }

  const call = <T>(state: Channel, request: Outgoing, read: (message: Result) => T) => {
    if (state.stopped) return Promise.reject(new Error("Indexing worker is unavailable."))
    const id = state.id++
    const message: Request = { ...request, id }
    return new Promise<T>((resolve, reject) => {
      state.pending.set(id, {
        resolve(result) {
          try {
            resolve(read(result))
          } catch (err) {
            reject(err)
          }
        },
        reject,
      })
      state.task.postMessage(message)
    })
  }

  const worker = (directory: string, root: string, hooks: Hooks): Host => {
    const key = zeroID(directory, root)
    const state = channel()
    let active = true
    let callbacks = hooks
    let generation: string | undefined
    let lifetime = new AbortController()

    const host: Host = {
      use(next) {
        callbacks = next
        active = true
        state.hosts.set(key, host)
      },
      event(message) {
        if (!active) return
        if (message.event === "status") callbacks.status(message.data)
        if (message.event === "telemetry") callbacks.telemetry(message.data)
        if (message.event === "warning") callbacks.warning(message.data)
        if (message.event === "log") callbacks.log(message.data)
      },
      async embedding(message, send) {
        const check = () => {
          if (!active || message.generation !== generation || state.hosts.get(key) !== host) throw new Error(stale)
        }
        check()
        const transport = callbacks.transport
        if (message.body === undefined) {
          if (transport && "beforeEmbedding" in transport) await transport.beforeEmbedding()
          check()
          send({ ok: true })
          return
        }
        if (!transport || !("managed" in transport)) throw new Error("Managed indexing transport is unavailable.")
        const response = await transport.managed(message.body, lifetime.signal, message.validationTimeoutMs)
        check()
        transport.checkCurrent()
        send({ ok: true, response })
      },
      fail(err) {
        if (!active) return
        active = false
        lifetime.abort()
        callbacks.failure(err)
      },
      init(config, baselineDirectory) {
        lifetime.abort()
        lifetime = new AbortController()
        active = true
        generation = crypto.randomUUID()
        state.hosts.set(key, host)
        return call(
          state,
          {
            type: "request",
            key,
            method: "init",
            input: {
              directory,
              root,
              config,
              baselineDirectory,
              lancedbPath: process.env.KILO_LANCEDB_PATH,
              managed: !!callbacks.transport && "managed" in callbacks.transport,
              generation,
            },
          },
          (message) => {
            if (message.ok && message.method === "init") return message.value
            throw new Error("Unexpected indexing worker init response.")
          },
        )
      },
      search(query, directoryPrefix) {
        return call(state, { type: "request", key, method: "search", input: { query, directoryPrefix } }, (message) => {
          if (message.ok && message.method === "search") return message.value
          throw new Error("Unexpected indexing worker search response.")
        })
      },
      async dispose() {
        if (!active || state.stopped) return
        active = false
        lifetime.abort()
        if (state.hosts.get(key) === host) state.hosts.delete(key)
        if (pool.get(key) === host) pool.delete(key)
        try {
          await withTimeout(
            call(state, { type: "request", key, method: "dispose", input: undefined }, (message) => {
              if (message.ok && message.method === "dispose") return message.value
              throw new Error("Unexpected indexing worker dispose response.")
            }),
            5000,
            "Indexing worker reset timed out",
          )
        } catch (err) {
          callbacks.failure(err)
        } finally {
          if (state.hosts.get(key) === host) state.hosts.delete(key)
          if (pool.get(key) === host) pool.delete(key)
        }
      },
    }
    state.hosts.set(key, host)
    return host
  }

  let factory: Factory | undefined

  export function create(directory: string, root: string, hooks: Hooks) {
    if (factory) return factory(directory, root, hooks)
    const key = zeroID(directory, root)
    const existing = pool.get(key)
    if (existing) {
      existing.use(hooks)
      return existing
    }
    const next = worker(directory, root, hooks)
    pool.set(key, next)
    return next
  }

  export async function clear(directory: string, root: string, config: IndexingConfigInput) {
    const key = zeroID(directory, root)
    const state = channel()
    // withTimeout keeps a ref'd timer alive while the unref'd worker handles deletion.
    // A blocked per-key queue must not prevent every future clear/start from settling.
    try {
      return await withTimeout(
        call(state, { type: "request", key, method: "clear", input: { directory, root, config } }, (message) => {
          if (message.ok && message.method === "clear") return message.value
          throw new Error("Unexpected indexing worker clear response.")
        }),
        30_000,
        "Indexing worker clear timed out",
      )
    } catch (err) {
      if (err instanceof Error && err.message === "Indexing worker clear timed out") state.fail(err)
      throw err
    }
  }

  export function override(next?: Factory) {
    factory = next
  }
}

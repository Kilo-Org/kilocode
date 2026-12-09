import type {
  IndexingConfigInput,
  IndexingTelemetryEvent,
  VectorStoreSearchResult,
} from "@kilocode/kilo-indexing/engine"
import type { IndexingStatus } from "@kilocode/kilo-indexing/status"
import type { Event, Log, Message, Request, Result } from "./indexing-worker-protocol"
import type { IndexingWarning } from "./indexing-warning"

export namespace IndexingWorker {
  export type Hooks = {
    status(status: IndexingStatus): void
    telemetry(event: IndexingTelemetryEvent): void
    warning(warning: IndexingWarning): void
    log(event: Log): void
    failure(err: unknown): void
    /** A fresh managed Gateway bearer for one embedding request; absent answers every mint with none. */
    mint?(): Promise<string | undefined>
    /** Whether the live organization policy still allows a third-party embedding dispatch; absent answers false. */
    verify?(): Promise<boolean>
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
    fail(err: unknown): void
    mint(): Promise<string | undefined>
    verify(): Promise<boolean>
  }

  type Outgoing =
    | Omit<Extract<Request, { method: "init" }>, "id">
    | Omit<Extract<Request, { method: "search" }>, "id">
    | Omit<Extract<Request, { method: "dispose" }>, "id">
    | Omit<Extract<Request, { method: "mint-result" }>, "id">
    | Omit<Extract<Request, { method: "policy-result" }>, "id">

  type Channel = {
    task: Worker
    pending: Map<number, { resolve(message: Result): void; reject(err: unknown): void }>
    hosts: Map<string, Host>
    id: number
    stopped: boolean
  }

  const pool = new Map<string, Host>()
  let shared: Channel | undefined
  // The worker entry lands next to the shared chunks in the executable (packages/kilo-cli/src/indexing-worker.ts), so
  // the relative URL resolves in source and in the compiled binary alike.
  let location: URL | undefined

  const channel = () => {
    if (shared && !shared.stopped) return shared

    const state: Channel = {
      task: new Worker(location ?? new URL("./indexing-worker.js", import.meta.url), { ref: false }),
      pending: new Map(),
      hosts: new Map(),
      id: 0,
      stopped: false,
    }

    const fail = (err: unknown) => {
      if (state.stopped) return
      state.stopped = true
      for (const item of state.pending.values()) item.reject(err)
      state.pending.clear()
      for (const host of state.hosts.values()) host.fail(err)
      state.hosts.clear()
      pool.clear()
      if (shared === state) shared = undefined
    }

    state.task.onmessage = (event: MessageEvent<Message>) => {
      const message = event.data
      if (message.type === "mint-request") {
        // The worker remints its managed Gateway bearer at the embedding-request boundary; answer out of
        // band so the mint never waits on the request queue the embedding call itself occupies.
        const host = state.hosts.get(message.key)
        void Promise.resolve(host?.mint()).then(
          (token) => {
            if (state.stopped) return
            state.task.postMessage({
              type: "request",
              id: state.id++,
              key: message.key,
              method: "mint-result",
              input: { mintID: message.id, token },
            } satisfies Request)
          },
          () => undefined,
        )
        return
      }
      if (message.type === "policy-request") {
        // A live organization-policy read, also answered out of band. A host without the hook, or a failed read,
        // answers `false` so the embedder fails closed instead of sending under an unverified policy.
        const host = state.hosts.get(message.key)
        void Promise.resolve(host?.verify?.() ?? false).then(
          (allowed) => {
            if (state.stopped) return
            state.task.postMessage({
              type: "request",
              id: state.id++,
              key: message.key,
              method: "policy-result",
              input: { policyID: message.id, allowed },
            } satisfies Request)
          },
          () => {
            if (state.stopped) return
            state.task.postMessage({
              type: "request",
              id: state.id++,
              key: message.key,
              method: "policy-result",
              input: { policyID: message.id, allowed: false },
            } satisfies Request)
          },
        )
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
      request.reject(new Error(message.error))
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
      fail(err) {
        if (!active) return
        active = false
        callbacks.failure(err)
      },
      mint() {
        if (!active || !callbacks.mint) return Promise.resolve(undefined)
        return callbacks.mint().catch(() => undefined)
      },
      verify() {
        if (!active || !callbacks.verify) return Promise.resolve(false)
        return callbacks.verify().catch(() => false)
      },
      init(config, baselineDirectory) {
        active = true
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

  export function override(next?: Factory) {
    factory = next
  }

  /** Test seam: the worker entry to start instead of the default one. */
  export function entry(next?: URL) {
    location = next
  }
}

function zeroID(...parts: string[]) {
  return parts.join("\0")
}

function withTimeout<T>(promise: Promise<T>, ms: number, label?: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout>
  return Promise.race([
    promise.finally(() => {
      clearTimeout(timeout)
    }),
    new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        reject(new Error(label ?? `Operation timed out after ${ms}ms`))
      }, ms)
    }),
  ])
}

// The move to Kilo v2, seen from the extension host. On a machine that still has to move, the server serves only the
// move (packages/kilo-cli/src/migration/gate.ts): the host follows its status through the `kilocode.migration` RPC and
// holds what would call the server or touch Kilo v1's files (the Agent Manager state) until the move is done. During
// the move the server starts again on `kilo.db` in its own process, so the status call fails for a moment and is asked
// again. Plugins load asynchronously: the host waits for the migration plugin, the server never does.
import { OpenCode } from "@opencode/client"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { local } from "./local"
import type { Target } from "./relay"
import type { MigrationSnapshot } from "./shared/migration-state"

/** A status, or `absent` when the server has no migration plugin (and so no gate). */
export type StatusRead = () => Promise<KiloMigrationRpc.Status | "absent">

const OPEN = new Set<KiloMigrationRpc.State>(["no_v1_data", "done"])
const PLUGIN = "kilocode.migration"

/** Reads the status from the server `server()` returns now: after the manager starts a new one, from that one. */
export function readMigrationStatus(input: { server: () => Promise<Target>; directory: string }): StatusRead {
  return async () => {
    const server = await input.server()
    const api = OpenCode.make({ baseUrl: server.url, headers: { authorization: server.authorization }, fetch: local })
    const location = { directory: input.directory }
    return api
      .rpc(KiloMigrationRpc.Definition)
      .status({}, { location })
      .catch(async (error: unknown) => {
        if (!isUnavailable(error)) throw error
        // A Location lists its plugins only once all of them are registered, so a listing without the migration
        // plugin means this server has none; an empty one means it is still loading.
        const plugins = await api.plugin.list({ location })
        if (plugins.data.length > 0 && !plugins.data.some((plugin) => plugin.id === PLUGIN)) return "absent" as const
        throw error
      })
  }
}

/** Follows the status until the server serves everything; starts with the first server start. */
export function createMigrationWatch(input: {
  status: StatusRead
  log: (text: string) => void
  interval?: number
}) {
  // Until the first answer the sidebar waits for it, so ask often; then follow the move once a second.
  const interval = input.interval ?? 1_000
  const first = Math.min(interval, 250)
  const listeners = new Set<(snapshot: MigrationSnapshot) => void>()
  const state = { current: { phase: "checking" } as MigrationSnapshot, running: false, disposed: false, last: "" }
  // VS Code 1.95 runs Node 20, which has no Promise.withResolvers.
  const opened = { resolve: () => {} } as { resolve: () => void; promise: Promise<void> }
  opened.promise = new Promise<void>((resolve) => (opened.resolve = resolve))

  const set = (next: MigrationSnapshot) => {
    if (JSON.stringify(next) === JSON.stringify(state.current)) return
    state.current = next
    if (next.phase === "open") opened.resolve()
    listeners.forEach((listener) => listener(next))
  }

  const moved = () => state.current.phase === "open"

  const loop = async () => {
    let failures = 0
    while (!state.disposed && !moved()) {
      const result = await input.status().then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      )
      if (state.disposed) return
      if ("value" in result) {
        failures = 0
        set(snapshot(result.value))
      }
      if ("error" in result) {
        report(describe(result.error))
        if (++failures >= 3) set({ phase: "gated", unavailable: true })
      }
      if (moved()) return
      await new Promise((resolve) => setTimeout(resolve, state.current.phase === "checking" ? first : interval))
    }
  }

  // The server is away during its restart onto `kilo.db`; log each new failure once, not every second.
  const report = (text: string) => {
    if (text !== state.last) input.log(`Migration status: ${text}`)
    state.last = text
  }

  /** Starts following the status; a call while it follows, or once the machine has moved, does nothing. */
  const start = () => {
    if (state.running || state.disposed || moved()) return
    state.running = true
    void loop().finally(() => (state.running = false))
  }

  const onChange = (listener: (snapshot: MigrationSnapshot) => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }

  return {
    start,
    onChange,
    /** Resolves once the server serves everything. */
    ready: () => opened.promise,
    /** The first answer: at once when there is one, else once the status is known. Starts following it. */
    settled(): Promise<MigrationSnapshot> {
      if (state.disposed) return Promise.resolve({ phase: "gated", unavailable: true })
      if (state.current.phase !== "checking") return Promise.resolve(state.current)
      start()
      return new Promise((resolve) => {
        const stop = onChange((next) => {
          stop()
          resolve(next)
        })
      })
    },
    snapshot: () => state.current,
    dispose() {
      state.disposed = true
      if (state.current.phase === "checking") set({ phase: "gated", unavailable: true })
      listeners.clear()
    },
  }
}

export type MigrationWatch = ReturnType<typeof createMigrationWatch>

function snapshot(value: KiloMigrationRpc.Status | "absent"): MigrationSnapshot {
  if (value === "absent") return { phase: "open" }
  return { phase: !value.elsewhere && OPEN.has(value.state) ? "open" : "gated", status: value }
}

function describe(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message)
  return String(error)
}

function isUnavailable(error: unknown) {
  return typeof error === "object" && error !== null && "type" in error && error.type === "rpc.unavailable"
}

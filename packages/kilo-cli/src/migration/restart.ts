// The restart onto `kilo.db` (host composition, rung 2). A server the store gate kept on the in-memory store starts its
// server again once `v2-install.json` opens the store: the migration service asks for it here, and the host's
// server-process mirror stops the routes and starts them again on the same port with the same password, so clients
// only reconnect (Decision, 2026-12-13). One server per process, so the request is process-wide.
export * as MigrationRestart from "./restart"

import { Effect } from "effect"

const waiting = new Set<() => void>()
const state = { pending: false, behind: false }

/**
 * Marks this process as behind: its server runs on the in-memory store the store gate gave it, so it serves none of
 * the moved sessions. Until it starts again on `kilo.db`, a finished move reads as still restarting (`seen`), so the gate
 * stays closed and no client takes the empty store for the moved one.
 */
export function behind(value: boolean) {
  state.behind = value
}

/** The state this process's clients see: a done move stays `restarting` until a server that is behind starts again. */
export function seen<S extends string>(value: S): S | "restarting" {
  return value === "done" && state.behind ? "restarting" : value
}

/** Asks the server of this process to start again. A request made while nobody waits is kept for the next wait. */
export function request() {
  state.pending = true
  for (const wake of [...waiting]) wake()
}

/** Resolves once a restart is asked for, and takes the request. */
export const requested = Effect.callback<void>((resume) => {
  const wake = () => {
    state.pending = false
    waiting.delete(wake)
    resume(Effect.void)
  }
  if (state.pending) return void wake()
  waiting.add(wake)
  return Effect.sync(() => void waiting.delete(wake))
})

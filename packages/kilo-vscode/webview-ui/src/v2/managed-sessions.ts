import { batch } from "solid-js"
import type { ManagedSessionState } from "../../../src/managed-sessions"
import { setManagedSessions } from "./kilo-settings"
import type { V2 } from "./scope"

export function syncManagedSessions(v2: Pick<V2, "data" | "report">, state: ManagedSessionState) {
  const session = v2.data.session
  const running = new Set(state.running)
  batch(() => {
    setManagedSessions(state.ids)
    for (const id of state.ids) session.setStatus(id, running.has(id) ? "running" : "idle")
  })
  if (!state.connected) return

  // The event stream is live-only. On reattachment, reload what may have changed during the gap.
  for (const id of state.ids) {
    if (!session.get(id)) continue
    for (const resource of [session, session.message, session.pending, session.permission, session.form]) {
      resource.invalidate(id)
      void resource.sync(id).catch(v2.report)
    }
  }
}

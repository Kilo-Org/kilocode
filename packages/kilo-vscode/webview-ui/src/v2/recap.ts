// Session recap state and presence reporting for VS Code Sidebar and Agent Manager. The webview reports
// `kilocode.recap.seen` while a session is on screen and calls `kilocode.recap.check` when it returns to one; the server
// decides whether the session was out of sight long enough for a recap.
import { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { readListed } from "../../../src/shared/plugin-inventory"
import { useVSCode } from "../context/vscode"
import { useV2 } from "./client"
import { promptDrafts } from "./prompt"
import { visibleRecap } from "./recap-text"
import { createPresenceTracker } from "./recap-tracker"
import { useViewActive } from "./view-active"

export type RecapState = KiloRecapRpc.State

// How often an on-screen session refreshes its last-seen time; well below the away threshold.
const SEEN_INTERVAL_MS = 60_000

export function createRecap(input: {
  session: Accessor<string | undefined>
  draftKey: Accessor<string>
  readOnly?: Accessor<boolean>
}) {
  const v2 = useV2()
  const vscode = useVSCode()
  const viewActive = useViewActive()
  const rpc = v2.api.rpc(KiloRecapRpc.Definition)
  const location = { directory: v2.directory }

  const [state, setState] = createSignal<RecapState>()

  // Versions are per session, so leaving one session cannot invalidate another's load or check.
  const versions = new Map<string, number>()
  let pendingCheck: string | undefined
  // One ticket per running check, so a check that settles after leaving cannot clear a newer check's marker.
  const checking = new Map<string, Set<number>>()
  let tickets = 0

  const version = (id: string) => versions.get(id) ?? 0
  const bump = (id: string) => versions.set(id, version(id) + 1)

  const hasDraft = () => promptDrafts.get(input.draftKey()).trim().length > 0
  const visible = () => !input.readOnly?.() && vscode.active() && viewActive()
  const focused = () => visible() && vscode.windowFocused()

  // An automatic recap belongs to one return: it only appears from a check (or updates one already shown), so
  // reopening a session does not bring back an old recap.
  const accept = (next: RecapState | undefined, adopt: boolean) => {
    if (next?.source === "auto" && !adopt && !state()) return
    setState(next)
  }

  const seen = (id: string) => {
    if (v2.connection.status() !== "connected") return
    void rpc.seen({ sessionID: id }, { location }).catch(() => undefined)
  }

  const load = (id: string) => {
    const start = version(id)
    void readListed({
      api: v2.api,
      directory: v2.directory,
      active: () => input.session() === id && version(id) === start,
      read: () => rpc.get({ sessionID: id }, { location }),
    }).then(
      (next) => {
        if (input.session() === id && version(id) === start) accept(visibleRecap(next), false)
      },
      () => undefined,
    )
  }

  const runCheck = (id: string) => {
    // A check also marks the session seen, so a skipped check must still report it.
    if (hasDraft()) {
      seen(id)
      return
    }
    const start = version(id)
    const running: Set<number> = checking.get(id) ?? new Set()
    const ticket = ++tickets
    running.add(ticket)
    checking.set(id, running)
    void readListed({
      api: v2.api,
      directory: v2.directory,
      active: () => input.session() === id && version(id) === start,
      read: () => rpc.check({ sessionID: id }, { location }),
    })
      .then(
        (next) => {
          if (next && input.session() === id && version(id) === start) accept(visibleRecap(next), true)
        },
        () => undefined,
      )
      .finally(() => {
        running.delete(ticket)
        if (running.size === 0 && checking.get(id) === running) checking.delete(id)
      })
  }

  const tracker = createPresenceTracker({
    onReturn: (sessionID) => {
      if (v2.connection.status() !== "connected") {
        pendingCheck = sessionID
        return
      }
      pendingCheck = undefined
      runCheck(sessionID)
    },
    // Leaving the session ends its return: drop an automatic recap and invalidate checks still in flight.
    onLeave: (sessionID) => {
      seen(sessionID)
      // A switch back must not inherit the previous return's check, so its marker always goes.
      checking.delete(sessionID)
      // The session switch bumps the old session's version and clears state itself; only a leave of the session still
      // on screen may drop its automatic recap.
      if (sessionID !== input.session() || state()?.source === "manual") return
      bump(sessionID)
      setState(undefined)
    },
  })

  const heartbeat = setInterval(() => {
    const id = tracker.present()
    if (id && focused()) seen(id)
  }, SEEN_INTERVAL_MS)
  onCleanup(() => {
    clearInterval(heartbeat)
    const id = tracker.present()
    if (id) seen(id)
  })

  onCleanup(
    rpc.events.on("updated", (event) => {
      if (event.data.sessionID !== input.session()) return
      bump(event.data.sessionID)
      accept(visibleRecap(event.data.recap), checking.has(event.data.sessionID))
    }),
  )
  onCleanup(
    v2.data.on("config.updated", () => {
      const id = input.session()
      if (!id || v2.connection.status() !== "connected") return
      bump(id)
      load(id)
    }),
  )

  createEffect(
    on([input.session, v2.connection.status] as const, ([id, status], previous) => {
      if (id !== previous?.[0]) {
        if (previous?.[0]) bump(previous[0])
        setState(undefined)
      }
      if (!id || status !== "connected") return
      load(id)
      if (pendingCheck === id && focused()) {
        pendingCheck = undefined
        runCheck(id)
      }
    }),
  )

  createEffect(() => {
    tracker.update(input.session(), visible(), vscode.windowFocused())
  })

  const dismiss = () => {
    const id = input.session()
    if (!id) return
    bump(id)
    setState(undefined)
    void rpc.dismiss({ sessionID: id }, { location }).catch(() => undefined)
  }

  return {
    state,
    dismiss,
  }
}

// Session recap state and away/return trigger for VS Code Sidebar and Agent Manager.
import { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { readListed } from "../../../src/shared/plugin-inventory"
import { useVSCode } from "../context/vscode"
import { useV2 } from "./client"
import { promptDrafts } from "./prompt"
import { createPresenceTracker } from "./recap-tracker"
import { useViewActive } from "./view-active"

export type RecapState = KiloRecapRpc.State

function visible(state: RecapState | null | undefined): RecapState | undefined {
  const text = state?.text?.trim()
  // Older generators stored a clipped fragment when the model exceeded its budget.
  return state?.status === "ready" && text && !/(?:…|\.{3})$/.test(text) ? state : undefined
}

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

  let version = 0
  let pendingCheck: { sessionID: string; awayMs: number | undefined } | undefined

  const hasDraft = () => promptDrafts.get(input.draftKey()).trim().length > 0
  const present = () => !input.readOnly?.() && vscode.active() && vscode.windowFocused() && viewActive()

  const load = (id: string) => {
    const start = version
    void readListed({
      api: v2.api,
      directory: v2.directory,
      active: () => input.session() === id && version === start,
      read: () => rpc.get({ sessionID: id }, { location }),
    }).then(
      (next) => {
        if (input.session() === id && version === start) setState(visible(next))
      },
      () => undefined,
    )
  }

  const runCheck = (id: string, awayMs: number | undefined) => {
    if (hasDraft()) return
    const start = version
    void readListed({
      api: v2.api,
      directory: v2.directory,
      active: () => input.session() === id && version === start,
      read: () => rpc.check(awayMs === undefined ? { sessionID: id } : { sessionID: id, awayMs }, { location }),
    }).then(
      (next) => {
        if (next && input.session() === id && version === start) setState(visible(next))
      },
      () => undefined,
    )
  }

  const tracker = createPresenceTracker({
    onReturn: (sessionID, awayMs) => {
      if (v2.connection.status() !== "connected") {
        pendingCheck = { sessionID, awayMs }
        return
      }
      pendingCheck = undefined
      runCheck(sessionID, awayMs)
    },
  })

  onCleanup(
    rpc.events.on("updated", (event) => {
      if (event.data.sessionID !== input.session()) return
      version++
      setState(visible(event.data.recap))
    }),
  )

  createEffect(
    on([input.session, v2.connection.status] as const, ([id, status], previous) => {
      if (id !== previous?.[0]) {
        version++
        setState(undefined)
      }
      if (!id || status !== "connected") return
      load(id)
      if (pendingCheck && pendingCheck.sessionID === id && present()) {
        const queued = pendingCheck
        pendingCheck = undefined
        runCheck(queued.sessionID, queued.awayMs)
      }
    }),
  )

  createEffect(() => {
    tracker.update(input.session(), present(), vscode.focused())
  })

  const dismiss = () => {
    const id = input.session()
    if (!id) return
    version++
    setState(undefined)
    void rpc.dismiss({ sessionID: id }, { location }).catch(() => undefined)
  }

  return {
    state,
    dismiss,
  }
}

// Active review status for the open session on `kilocode.review` RPC: fetched when the session changes or the server
// reconnects, and kept current from `statusUpdated` events so Stop / Escape can cancel an in-progress review at any stage.
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { useV2 } from "./client"

export function createReviewStatus(session: Accessor<string | undefined>) {
  const v2 = useV2()
  const rpc = v2.api.rpc(KiloReviewRpc.Definition)
  const location = { directory: v2.directory }
  const [status, setStatus] = createSignal<KiloReviewRpc.ReviewStatus>()
  let turn = 0

  const load = (id: string) => {
    const current = ++turn
    void rpc.getStatus({ sessionID: id }, { location }).then(
      (next) => {
        if (current === turn && session() === id) setStatus(next)
      },
      () => undefined,
    )
  }

  onCleanup(
    rpc.events.on("statusUpdated", (event) => {
      if (event.data.sessionID !== session()) return
      turn++
      setStatus(event.data.status)
    }),
  )

  createEffect(
    on([session, v2.connection.status] as const, ([id, conn], previous) => {
      if (id !== previous?.[0]) setStatus(undefined)
      if (id && conn === "connected") load(id)
    }),
  )

  const cancel = () => {
    const id = session()
    if (!id) return
    void rpc
      .cancel({ sessionID: id }, { location })
      .then((result) => {
        if (!result.cancelled && session() === id) load(id)
      })
      .catch((error: unknown) => {
        v2.report(error)
        if (session() === id) load(id)
      })
  }

  return {
    status,
    active: () => Boolean(status()?.active),
    cancel,
  }
}

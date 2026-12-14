import { KiloFlowRpc } from "@opencode/schema/kilocode/flow"
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { readListed } from "../../../src/shared/plugin-inventory"
import { useV2 } from "./client"
import { useViewActive } from "./view-active"

export function createFlowCosts(session: () => string) {
  const v2 = useV2()
  const visible = useViewActive()
  const rpc = v2.api.rpc(KiloFlowRpc.Definition)
  const projectID = createMemo(() => v2.data.session.get(session())?.projectID)
  const [flows, setFlows] = createSignal<readonly KiloFlowRpc.Cost[]>([])
  const [failed, setFailed] = createSignal(false)
  const [revision, refresh] = createSignal(0)
  const reload = () => refresh((n) => n + 1)

  createEffect(
    on(session, () => {
      setFlows([])
      setFailed(false)
    }),
  )

  createEffect(() => {
    if (!visible() || v2.connection.status() !== "connected") return
    const project = projectID()
    if (!project) return
    onCleanup(
      rpc.events.on("changed", (event) => {
        if (event.data.projectID === project) reload()
      }),
    )
    onCleanup(
      v2.data.on("session.deleted", () => {
        if (flows().length) reload()
      }),
    )
  })

  createEffect(() => {
    revision()
    if (!visible() || v2.connection.status() !== "connected") return
    const sourceSessionID = session()
    if (!projectID()) return
    const controller = new AbortController()
    const signal = controller.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => {
      controller.abort()
      clearTimeout(timer)
    })
    void readListed({
      api: v2.api,
      directory: v2.directory,
      active: () => !signal.aborted,
      read: () => rpc.costs({ sourceSessionID }, { location: { directory: v2.directory }, signal }),
    })
      .then((result) => {
        if (signal.aborted) return
        setFlows(result.flows)
        setFailed(false)
        // A run can be in another worktree. Its intermediate costs don't arrive on the source session's stream.
        if (result.flows.some((flow) => flow.active)) timer = setTimeout(reload, 5_000)
      })
      .catch((error: unknown) => {
        if (signal.aborted) return
        if (
          error &&
          typeof error === "object" &&
          "type" in error &&
          (error.type === "rpc.unavailable" || error.type === "rpc.method_not_found")
        ) {
          setFlows([])
          setFailed(false)
          return
        }
        setFailed(true)
        if (flows().some((flow) => flow.active)) timer = setTimeout(reload, 10_000)
      })
  })
  return { flows, failed, reload }
}

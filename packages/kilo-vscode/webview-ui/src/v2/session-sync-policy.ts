import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { createEffect, createSignal, on, onCleanup } from "solid-js"
import type { V2 } from "./client"

/** Read policy only while the card is mounted. A new account event invalidates even an unfinished read. */
export function createSessionSyncDenial(v2: V2) {
  const rpc = v2.api.rpc(KiloGatewayRpc.Definition)
  const [denial, setDenial] = createSignal<{ organizationName?: string }>()
  let pending: AbortController | undefined
  const refresh = () => {
    pending?.abort()
    setDenial(undefined)
    if (v2.connection.status() !== "connected") return
    const request = new AbortController()
    pending = request
    void rpc.sessionSyncPolicy({}, { location: { directory: v2.directory }, signal: request.signal }).then(
      (policy) => {
        if (!request.signal.aborted && policy?.denied) setDenial(policy)
      },
      () => undefined,
    )
  }
  createEffect(on(v2.connection.status, refresh))
  onCleanup(v2.data.on("rpc.kilocode.gateway.organization", refresh))
  for (const type of ["credential.switched", "credential.updated"] as const) {
    onCleanup(v2.data.on(type, (event) => event.data.integrationID === "kilo" && refresh()))
  }
  for (const type of ["provider.updated", "plugin.updated"] as const) {
    onCleanup(
      v2.data.on(
        type,
        (event) => (!event.location || event.location.directory === v2.data.location.default().directory) && refresh(),
      ),
    )
  }
  onCleanup(() => pending?.abort())
  return denial
}

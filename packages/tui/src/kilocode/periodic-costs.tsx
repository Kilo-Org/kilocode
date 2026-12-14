import { dict } from "@kilocode/kilo-i18n/en"
import type { KiloFlowRpc } from "@opencode/schema/kilocode/flow"
import type { ColorInput } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createSignal, onCleanup, Show } from "solid-js"
import { formatCost } from "./usage-data"

const ACTIVE_REFRESH_MS = 5_000

export function createFlowCosts(
  load: (signal: AbortSignal) => Promise<{ flows: readonly KiloFlowRpc.Cost[] }>,
  enabled: () => boolean,
) {
  const [costs, setCosts] = createSignal(new Map<KiloFlowRpc.ID, KiloFlowRpc.Cost>())
  const { clock } = useRenderer()
  const request = new AbortController()
  let timer: ReturnType<typeof clock.setTimeout> | undefined
  let loading = false
  let queued = false
  let active = false

  async function refresh() {
    if (request.signal.aborted || !enabled()) return
    if (loading) {
      queued = true
      return
    }
    if (timer !== undefined) clock.clearTimeout(timer)
    loading = true
    // A server without cost support still serves the rest of the dialog. If an execution was active, keep refreshing
    // through transient failures, but hide amounts until the next successful read.
    await Promise.resolve()
      .then(() => load(request.signal))
      .then(
        ({ flows }) => {
          if (request.signal.aborted) return
          active = flows.some((flow) => flow.active)
          setCosts(new Map(flows.map((flow) => [flow.flowID, flow])))
        },
        () => {
          if (!request.signal.aborted) setCosts(new Map())
        },
      )
    loading = false
    if (queued) {
      queued = false
      void refresh()
      return
    }
    if (!request.signal.aborted && active && enabled())
      timer = clock.setTimeout(() => void refresh(), ACTIVE_REFRESH_MS)
  }

  onCleanup(() => {
    request.abort()
    if (timer !== undefined) clock.clearTimeout(timer)
  })

  return {
    refresh,
    forFlow(flow: KiloFlowRpc.Info | undefined) {
      if (flow?.reference.type === "managed") return costs().get(flow.reference.flowID)
    },
  }
}

export function costCoverage(cost?: KiloFlowRpc.Cost, runs?: readonly KiloFlowRpc.Run[]) {
  if (!cost?.count || !runs) return
  const retained = new Set(runs.map((run) => run.sessionID))
  const shown = cost.runs.filter((run) => retained.has(run.sessionID)).length
  if (shown === cost.count) return
  return `${dict["flow.cost.runs"]}: ${shown}/${cost.count}`
}

export function CostAmount(props: { value?: number; fg: ColorInput }) {
  return (
    <Show when={props.value !== undefined && formatCost(props.value)}>
      {(amount) => (
        <text fg={props.fg} flexShrink={0} wrapMode="none">
          {amount()}
        </text>
      )}
    </Show>
  )
}

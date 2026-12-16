import type { PermissionRequest } from "@opencode/client"
import { createMemo, createSignal, mapArray, onCleanup, type Accessor } from "solid-js"
import { canAutoApprove } from "../../../src/shared/auto-approve-eligibility"

// A missed event or unresponsive host must still leave the user a way to reply.
const AUTO_APPROVE_FALLBACK_MS = 5_000

/** Keep automatic replies out of the dock without changing the pending permissions used to gate actions. */
export function createPermissionPresentation(input: {
  session: Accessor<string | undefined>
  requests: Accessor<PermissionRequest[]>
  autoApprove: Accessor<boolean>
  failed: Accessor<readonly string[]>
}) {
  // Key timers by identity, not list position or object reference. Removing a request disposes its timer.
  const timers = createMemo(
    mapArray(
      () => input.requests().map((item) => JSON.stringify([input.session(), item.sessionID, item.id])),
      () => {
        const [ready, setReady] = createSignal(false)
        const timer = setTimeout(() => setReady(true), AUTO_APPROVE_FALLBACK_MS)
        onCleanup(() => clearTimeout(timer))
        return ready
      },
    ),
  )
  const selected = createMemo<{ session?: string; request?: PermissionRequest }>((previous) => {
    const session = input.session()
    const requests = input.requests()
    // Keep the keyed dock and rejection draft across toggle changes and out-of-order failures.
    const active = previous?.session === session ? previous?.request : undefined
    const current = active && requests.find((item) => item.id === active.id && item.sessionID === active.sessionID)
    if (!input.autoApprove()) return { session, request: current ?? requests[0] }
    const human = requests.find((item) => !canAutoApprove(item))
    if (human) return { session, request: human }
    if (current) return { session, request: current }
    const failed = input.failed()
    const ready = timers()
    const request = requests.find((item) => failed.includes(item.id)) ?? requests.find((_, index) => ready[index]?.())
    return { session, request }
  })
  return createMemo(() => selected().request)
}
